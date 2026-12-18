// bb runner — job runner daemon. Holds an outbound SSE connection to the server (works behind NAT), runs
// `claude -p` jobs inside the allowed roots from ~/.buildyboy/runner.json, and reports back over HTTP.
//
// Queue design: the server owns the queue. It dispatches only what this runner can take (concurrency and
// one job per repo root), and the runner re-checks both; if it is busy anyway it answers `queued` and the
// server retries on a later dispatch. So no job state lives only on this machine.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { parseArgs } from 'node:util';
import type { JobView, RunnerCommand, RunnerEvent } from '../shared/types.ts';
import { makeApi, readSSE, type Api } from './api.ts';
import { resolveClaude, type Exe } from './claude.ts';
import { loadConfig, type RunnerConfig } from './config.ts';
import { startJob, type RunningJob } from './job.ts';
import { findHc, listTerminals, nameTab, resolveHc, resolveHerdrApp, resolveSpace, runHcCommand, runInTerminal, type SpaceResult } from './herdr.ts';
import { buildClaudeArgs, buildHcRunArgs, checkOptions, cleanTitle, type StoredJobOptions } from './options.ts';
import type { GateCommand, HcCommand, HcReport, LineCommand, LineReport } from '../shared/factory.ts';
import { readLine, runGate } from './gate.ts';
import { checkCwd, pathKey, repoRoot } from './paths.ts';
import { runVerify } from './proc.ts';

/**
 * Whether this process runs in a signed-in (interactive) Windows session. A Scheduled Task started at boot, before
 * anyone signed in, runs in session 0: hc terminals (interactive claude) cannot be started from there, claude -p jobs
 * can (SPEC §11.8). Null off Windows, or when tasklist cannot tell.
 */
export function interactiveSession(pid = process.pid): Promise<boolean | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((res) => {
    execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { timeout: 15_000, windowsHide: true }, (e, out) => {
      // "node.exe","1234","Console","1","50,000 K": the fourth field is the session number
      const n = e ? null : /^"[^"]*","\d+","[^"]*","(\d+)"/m.exec(String(out))?.[1];
      res(n == null ? null : Number(n) !== 0);
    });
  });
}

/** 0.2.0: the kit's built-in steps, the line file, checked `hc send`/`hc kill` (SPEC �12.4) */
export const RUNNER_VERSION = '0.2.0';

export interface Runner {
  stop(): Promise<void>;
  jobs: Map<string, RunningJob>;
}

function runExe(exe: Exe, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((res, rej) => {
    execFile(exe.command, [...exe.prefix, ...args], { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, shell: false }, (e, stdout) => (e ? rej(e) : res(stdout)));
  });
}

export function startRunner(opts: { configPath?: string; log?: (s: string) => void } = {}): Runner {
  const log = opts.log ?? ((s: string) => console.log(`[runner] ${s}`));
  const cfg: RunnerConfig = loadConfig(opts.configPath);
  const api: Api = makeApi(cfg.url, cfg.token);
  const jobs = new Map<string, RunningJob>();
  /** where finished jobs ran, for Verify (most recent 200) */
  const places = new Map<string, string>();
  /** hc launches in flight, so a re-sent job isn't started twice */
  const hcLaunching = new Set<string>();
  /** herdr spaces are resolved one at a time (two launches never both make one); those this runner made, by name */
  let spaceTurn: Promise<unknown> = Promise.resolve();
  const spacesMade = new Map<string, { id: string; at: number }>();
  const verifiable = new Map<string, Set<string>>();
  /** gates in flight (id -> abort), and recently seen gate ids so a re-sent command isn't started twice */
  const gates = new Map<string, { ac: AbortController; done: Promise<unknown> }>();
  const gatesSeen = new Set<string>();
  const ac = new AbortController();
  const timers: NodeJS.Timeout[] = [];
  let claudeVersion: string | null = null;
  // known before the first heartbeat: an hc launch must never reach a runner in session 0 for lack of it
  const interactive = interactiveSession();

  const report = (jobId: string, events: RunnerEvent[]) =>
    api.post(`/api/runner/jobs/${encodeURIComponent(jobId)}/events`, { events }).catch((e) => log(`job ${jobId}: report failed: ${e.message}`));

  const exe = (): Exe => resolveClaude(cfg.claudePath);

  function onJob(job: JobView) {
    if (jobs.has(job.id)) return; // re-sent after a reconnect; it's already running here
    const fail = (reason: string) => {
      log(`job ${job.id}: refused: ${reason}`);
      void report(job.id, [{ type: 'status', status: 'failed', exitCode: null, result: { reason } }]);
    };
    if (places.has(job.id)) return; // already finished here
    const where = checkCwd(job.cwd, cfg.allowedRoots);
    if (!where.ok) return fail(where.reason);
    if ((job.options as StoredJobOptions | undefined)?.launcher === 'hc') return void startInTerminal(job, where.cwd, fail);
    const sessionId = randomUUID();
    let args: string[];
    let bin: Exe;
    try {
      args = [...buildClaudeArgs(job.options, { sessionId, title: job.title }), ...cfg.pluginDirs.flatMap((d) => ['--plugin-dir', d])];
      bin = exe();
    } catch (e) {
      return fail((e as Error).message);
    }
    if (typeof job.promptText !== 'string' || !job.promptText.trim()) return fail('empty prompt');
    const root = repoRoot(where.cwd, where.root);
    const busy = jobs.size >= cfg.concurrency ? `runner busy (${jobs.size}/${cfg.concurrency})` : [...jobs.values()].some((j) => pathKey(j.root) === pathKey(root)) ? `another job is running in ${root}` : null;
    if (busy) {
      log(`job ${job.id}: deferred: ${busy}`);
      void report(job.id, [{ type: 'status', status: 'queued', result: { reason: busy } }]);
      return;
    }
    const j = startJob(job, args, bin, { cwd: where.cwd, root, sessionId }, { cfg, api, log });
    jobs.set(job.id, j);
    // verify may only run commands this job itself named (its Done when / verify list), never new ones from the server
    verifiable.set(job.id, new Set([...(job.options.verify ?? []), ...[...job.promptText.matchAll(/`([^`\n]+)`/g)].map((m) => m[1])].map((c) => c.trim())));
    if (verifiable.size > 200) verifiable.delete(verifiable.keys().next().value!);
    void j.done.then(() => {
      jobs.delete(job.id);
      places.set(job.id, j.workDir());
      if (places.size > 200) places.delete(places.keys().next().value!);
      void heartbeat();
    });
  }

  /** claude as an absolute program plus prefix (a .cmd shim is unwrapped), so hc never hands the prompt to a shell. */
  const claudeArgv = (): string[] => {
    const c = exe();
    return [c.command, ...c.prefix];
  };

  /** launcher "hc": start an interactive claude in a herdr terminal (argv only, no shell) and report where it went. */
  function startInTerminal(job: JobView, cwd: string, fail: (reason: string) => void) {
    if (hcLaunching.has(job.id)) return;
    const hc = resolveHc(cfg.hcPath);
    if (!hc) return fail('herdr (hc) is not installed on this machine; set "hcPath" in runner.json or launch with claude -p');
    if (typeof job.promptText !== 'string' || !job.promptText.trim()) return fail('empty prompt');
    const prompt = job.promptText;
    let o: StoredJobOptions;
    const argsFor = (space: string | null) => buildHcRunArgs(o, { jobId: job.id, cwd, title: job.title, prompt, program: claudeArgv(), pluginDirs: cfg.pluginDirs, space });
    try {
      o = checkOptions(job.options);
      argsFor(null); // every check before anything runs
    } catch (e) {
      return fail((e as Error).message);
    }
    hcLaunching.add(job.id);
    void (async () => {
      // the herdr-app space to show it in (§11.4): best effort, never in the way of the launch
      const app = resolveHerdrApp(cfg.herdrAppPath, findHc(cfg.hcPath));
      let space: SpaceResult | null = null;
      if (o.herdrSpace) {
        const turn = spaceTurn.then(() => resolveSpace(hc, app, o.herdrSpace!, cwd, spacesMade));
        spaceTurn = turn.catch(() => undefined);
        space = await turn.catch((e: Error) => ({ id: null, name: o.herdrSpace!, reason: e.message }));
      }
      let t: { address: string; name: string | null };
      try {
        t = await runInTerminal(hc, argsFor(space?.id ?? null));
      } catch (e) {
        return fail(`hc run failed: ${(e as Error).message}`);
      }
      const where = `herdr terminal ${t.address}${t.name ? ` (${t.name})` : ''}`;
      const shown = !space ? null : space.id !== null ? `Shown in the herdr space "${space.name}".` : `Not shown in the herdr app: ${space.reason}.`;
      log(`job ${job.id}: started in ${where}${shown ? `; ${shown}` : ''}`);
      places.set(job.id, cwd);
      void report(job.id, [
        { type: 'output', lines: [`Started in ${where} in ${cwd}`, ...(shown ? [shown] : [])] },
        {
          type: 'status', status: 'succeeded', exitCode: 0,
          result: { launcher: 'hc', terminal: t.address, name: t.name, herdr: space && (space.id !== null ? { space: space.id, spaceName: space.name } : { space: null, spaceName: space.name, reason: space.reason }) },
        },
      ]);
      if (space?.id && app) {
        const tabName = (o.taskId ?? cleanTitle(job.title)).slice(0, 40);
        void nameTab(app, t.address, tabName, space.created ? space.firstTab : null).then(
          (tab) => log(`job ${job.id}: ${tab ? `herdr tab ${tab} named "${tabName}"` : 'the herdr window did not show the terminal; its tab keeps no name'}`),
          (e: Error) => log(`job ${job.id}: herdr tab not named: ${e.message}`),
        );
      }
    })()
      .catch((e: Error) => fail(`hc launch failed: ${e.message}`))
      .finally(() => hcLaunching.delete(job.id));
  }

  async function onVerify(cmd: { jobId: string; commands: string[]; cwd?: string }) {
    const running = jobs.get(cmd.jobId);
    if (running) return void report(cmd.jobId, [{ type: 'verify', results: [{ command: '(verify)', ok: false, exitCode: null, output: 'job is still running' }] }]);
    const candidates = [places.get(cmd.jobId), cmd.cwd].filter((p): p is string => !!p);
    const where = candidates.map((p) => checkCwd(p, cfg.allowedRoots)).find((w) => w.ok);
    const commands = Array.isArray(cmd.commands) ? cmd.commands.filter((c) => typeof c === 'string' && c.trim()).slice(0, 30) : [];
    const allowed = verifiable.get(cmd.jobId);
    const refused = commands.filter((c) => !allowed?.has(c.trim()));
    if (refused.length) {
      return void report(cmd.jobId, [{ type: 'verify', results: refused.map((c) => ({ command: c, ok: false, exitCode: null, output: allowed ? 'refused: not one of this job\'s own Done-when commands' : 'refused: this runner did not run the job (verify on the machine that ran it, before it restarts)' })) }]);
    }
    if (!where || !where.ok) return void report(cmd.jobId, [{ type: 'verify', results: [{ command: '(verify)', ok: false, exitCode: null, output: 'job directory is not inside the allowed roots' }] }]);
    log(`job ${cmd.jobId}: verify ${commands.length} command(s) in ${where.cwd}`);
    const results = await runVerify(commands, where.cwd);
    await report(cmd.jobId, [{ type: 'verify', results }]);
  }

  /** gate: run the repo's recipe steps for one gate and report over HTTP. Gates don't count against job concurrency. */
  function onGate(run: GateCommand['run']) {
    const id = run?.id;
    if (typeof id !== 'string' || !id) return void log('gate command without an id; ignored');
    if (gates.has(id) || gatesSeen.has(id)) return; // re-sent after a reconnect
    gatesSeen.add(id);
    if (gatesSeen.size > 200) gatesSeen.delete(gatesSeen.values().next().value!);
    const gac = new AbortController();
    const done = runGate(run, { allowedRoots: cfg.allowedRoots, api, log, signal: gac.signal, claudePath: cfg.claudePath, hcPath: cfg.hcPath })
      .catch((e: Error) => log(`gate ${id}: ${e.message}`))
      .finally(() => gates.delete(id));
    gates.set(id, { ac: gac, done });
  }

  /** a checked hc send / kill on a factory terminal (�12.4), reported to POST /api/runner/hc/:id */
  const hcSeen = new Set<string>();
  async function onHc(cmd: HcCommand) {
    if (typeof cmd?.id !== 'string' || !cmd.id || hcSeen.has(cmd.id)) return; // re-sent after a reconnect
    hcSeen.add(cmd.id);
    if (hcSeen.size > 500) hcSeen.delete(hcSeen.values().next().value!);
    let rep: HcReport;
    try {
      rep = await runHcCommand(resolveHc(cfg.hcPath), cmd, cfg.allowedRoots);
    } catch (e) {
      rep = { status: 'error', error: (e as Error).message };
    }
    log(`hc ${cmd.op} ${cmd.name}: ${rep.status === 'done' ? 'done' : rep.error}`);
    for (let i = 0; i < 5 && !ac.signal.aborted; i++) {
      try {
        await api.post(`/api/runner/hc/${encodeURIComponent(cmd.id)}`, rep);
        return;
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (typeof status === 'number' && status < 500) return;
        await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
      }
    }
  }

  /** the project's line, resolved, for "Check setup" (�12.3), reported to POST /api/runner/lines */
  async function onLine(cmd: LineCommand) {
    const r = readLine(cmd.checkout, cmd.lineFile, cfg.allowedRoots);
    await api
      .post('/api/runner/lines', { id: cmd.id, project: cmd.project, line: r.ok ? r.line : null, error: r.ok ? null : r.error } satisfies LineReport)
      .catch((e: Error) => log(`line ${cmd.project}: report failed: ${e.message}`));
  }

  function onCommand(c: (RunnerCommand & { cwd?: string }) | GateCommand | HcCommand | LineCommand) {
    if (c.type === 'gate') onGate(c.run);
    else if (c.type === 'hc') void onHc(c);
    else if (c.type === 'line') void onLine(c);
    else if (c.type === 'job') onJob(c.job);
    else if (c.type === 'stop') jobs.get(c.jobId)?.stop();
    else if (c.type === 'message') {
      if (!jobs.get(c.jobId)?.message(c.text)) log(`job ${c.jobId}: follow-up not delivered (not running here)`);
    } else if (c.type === 'verify') void onVerify(c);
  }

  async function heartbeat() {
    try {
      await api.post('/api/runner/heartbeat', {
        version: RUNNER_VERSION,
        hostname: hostname(),
        platform: process.platform,
        allowedRoots: cfg.allowedRoots,
        concurrency: cfg.concurrency,
        claudeVersion,
        interactiveSession: await interactive,
        running: [...jobs.values()].map((j) => ({ jobId: j.id, sessionId: j.sessionId(), pid: j.pid() ?? null, startedAt: j.startedAt, cwd: j.cwd })),
      });
    } catch (e) {
      log(`heartbeat failed: ${(e as Error).message}`);
    }
  }

  async function reportAgents() {
    try {
      const out = await runExe(exe(), ['agents', '--json', '--all'], 15_000);
      const agents = JSON.parse(out);
      await api.post('/api/runner/agents', { agents });
    } catch {
      // best effort: older claude, no agents, or server away
    }
  }

  async function reportTerminals() {
    try {
      const hc = resolveHc(cfg.hcPath);
      if (!hc) return;
      const takenAt = Date.now(); // lets the server tell a closed terminal from one newer than this listing
      await api.post('/api/runner/terminals', { terminals: await listTerminals(hc), takenAt });
    } catch {
      // best effort: hc not running, older hc, or server away
    }
  }

  async function connectLoop() {
    let backoff = 1000;
    while (!ac.signal.aborted) {
      let opened = false;
      try {
        await readSSE(api, '/api/runner/stream', (event, data) => {
          if (!opened) {
            opened = true;
            backoff = 1000;
            log(`connected to ${cfg.url}`);
            void heartbeat();
          }
          if (event !== 'command') return;
          try {
            onCommand(JSON.parse(data));
          } catch (e) {
            log(`bad command: ${(e as Error).message}`);
          }
        }, ac.signal);
      } catch (e) {
        if (!ac.signal.aborted) log(`stream error: ${(e as Error).message}`);
      }
      if (ac.signal.aborted) break;
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 30_000);
    }
  }

  void (async () => {
    try {
      claudeVersion = (await runExe(exe(), ['--version'], 15_000)).trim().slice(0, 100) || null;
    } catch {
      claudeVersion = null;
    }
    if ((await interactive) === false) log('no signed-in Windows session (started at boot): hc launches wait until a runner runs in a signed-in session; claude -p jobs run');
    log(`allowed roots: ${cfg.allowedRoots.join(', ')} · concurrency ${cfg.concurrency} · claude ${claudeVersion ?? 'not found'}`);
    void heartbeat();
    void reportAgents();
    void reportTerminals();
  })();
  const every = (ms: number, fn: () => void) => timers.push(setInterval(fn, ms));
  every(15_000, () => void heartbeat());
  every(60_000, () => void reportAgents());
  every(cfg.hcPollSeconds * 1000, () => void reportTerminals());
  void connectLoop();

  return {
    jobs,
    async stop() {
      ac.abort();
      timers.forEach(clearInterval);
      for (const j of jobs.values()) j.stop('runner shutting down');
      for (const g of gates.values()) g.ac.abort();
      await Promise.race([Promise.all([...[...jobs.values()].map((j) => j.done), ...[...gates.values()].map((g) => g.done)]),new Promise((r) => setTimeout(r, (cfg.stopGraceSeconds + 5) * 1000))]);
    },
  };
}

export async function runRunner(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { config: { type: 'string' } }, allowPositionals: false });
  let runner: Runner;
  try {
    runner = startRunner({ configPath: values.config });
  } catch (e) {
    console.error(`bb runner: ${(e as Error).message}`);
    process.exitCode = 1;
    return;
  }
  await new Promise<void>((resolve) => {
    const stop = () => void runner.stop().then(resolve);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
}
