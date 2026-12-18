// herdr (`hc`) integration on the machine side. The server never runs hc; the runner does (SPEC §11.4, §12.4).
// What is executed: `hc ls --json` (read), `hc run --bg --json …` with a validated argument list, and two checked
// commands on terminals the factory started: `hc send` and `hc kill`, only for a terminal named `bb-…` whose
// `hc get <name> --json` says that name and carries the label owner=buildyboy.
// The desktop app (herdr-app) shows the terminals the factory starts: `hc connect` reads its layout document (read only,
// works with the window closed); with the window open, `herdr-app do space.new` (focus false), `tab.rename` and
// `tab.close` of the first tab of a space it just made. Never a bare `herdr-app`: that opens the window.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, extname, join, resolve } from 'node:path';
import type { HcCommand, HcReport } from '../shared/factory.ts';
import type { Exe } from './claude.ts';
import { writeFactoryFiles } from './kit/exec.ts';
import { HERDR_ID_RE } from './options.ts';
import { checkCwd } from './paths.ts';

const OFF = /^(off|none|false|0)$/i;

const exeName = (name: string) => (process.platform === 'win32' ? `${name}.exe` : name);

/** A program's path: the env override, the configured path, then the defaults. "off" in either disables it. */
function findProgram(env: string | undefined, configured: string | undefined, defaults: string[]): string | null {
  if (env && OFF.test(env.trim())) return null;
  if (!env && configured && OFF.test(configured.trim())) return null;
  return [env, configured, ...defaults].find((c): c is string => !!c && existsSync(c)) ?? null;
}

/** A .mjs/.js script (tests use fakes) goes through node. */
const asExe = (p: string | null): Exe | null =>
  !p ? null : /^\.(mjs|js|cjs)$/i.test(extname(p)) ? { command: process.execPath, prefix: [resolve(p)] } : { command: p, prefix: [] };

/** hc's path: BUILDYBOY_HC, an explicit config path, herdr-core's default Windows install, then PATH. "off" disables it. */
export function findHc(configured?: string): string | null {
  const defaults = (process.env.PATH ?? '').split(delimiter).filter(Boolean).map((d) => join(d, exeName('hc')));
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) defaults.unshift(join(process.env.LOCALAPPDATA, 'Programs', 'herdr-core', 'hc.exe'));
  return findProgram(process.env.BUILDYBOY_HC, configured, defaults);
}

/** The hc command to run. Null when hc isn't installed. */
export function resolveHc(configured?: string): Exe | null {
  return asExe(findHc(configured));
}

/**
 * herdr-app's path: BUILDYBOY_HERDR_APP, "herdrAppPath" in runner.json, else the app of the same install as the hc in
 * use (`<hc folder>/../herdr-app/`, herdr's Windows layout, or hc's own folder): never one found elsewhere on PATH, which
 * may drive another core than hc's. "off" disables it.
 */
export function findHerdrApp(configured: string | undefined, hcPath: string | null): string | null {
  const dir = hcPath ? dirname(resolve(hcPath)) : null;
  return findProgram(process.env.BUILDYBOY_HERDR_APP, configured, dir ? [join(dir, '..', 'herdr-app', exeName('herdr-app')), join(dir, exeName('herdr-app'))] : []);
}

export function resolveHerdrApp(configured: string | undefined, hcPath: string | null): Exe | null {
  return asExe(findHerdrApp(configured, hcPath));
}

export interface HcTerminal {
  address: string;
  name: string | null;
  agent: string | null;
  cwd: string | null;
  state: string | null;
  status: string | null;
  turn: number | null;
  where: string | null;
}

function run(hc: Exe, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((res, rej) => {
    execFile(hc.command, [...hc.prefix, ...args], { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, shell: false }, (e, stdout, stderr) => {
      if (e) rej(new Error(`${String(stderr || e.message).trim().slice(0, 500)}`));
      else res(stdout);
    });
  });
}

const s = (v: unknown, max = 500): string | null => (typeof v === 'string' && v ? v.slice(0, max) : null);

/** `hc ls --json`, reduced to what the Floor shows. Throws when hc fails or prints something else. */
export async function listTerminals(hc: Exe): Promise<HcTerminal[]> {
  const out = JSON.parse(await run(hc, ['ls', '--json'], 10_000)) as { terminals?: unknown };
  if (!Array.isArray(out.terminals)) throw new Error('hc ls: no terminals list');
  const list: HcTerminal[] = [];
  for (const t of out.terminals.slice(0, 500)) {
    if (!t || typeof t !== 'object') continue;
    const o = t as Record<string, unknown>;
    const address = s(o.address, 100);
    if (!address) continue;
    list.push({ address, name: s(o.name, 100), agent: s(o.agent, 100), cwd: s(o.cwd, 1000), state: s(o.state, 40), status: s(o.status, 40), turn: typeof o.turn === 'number' && Number.isFinite(o.turn) ? Math.floor(o.turn) : null, where: s(o.where, 300) });
  }
  return list;
}

/** `hc run --bg --json …` with an argument list built by buildHcRunArgs. Returns the new terminal's address and name. */
export async function runInTerminal(hc: Exe, args: string[]): Promise<{ address: string; name: string | null }> {
  const out = await run(hc, args, 30_000);
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(out.slice(out.indexOf('{')));
  } catch {
    throw new Error(`hc run printed something unexpected: ${out.trim().slice(0, 200)}`);
  }
  const address = s(j.address, 100);
  if (!address) throw new Error(`hc run returned no terminal address: ${out.trim().slice(0, 200)}`);
  return { address, name: s(j.name, 100) };
}

// ---------- the herdr desktop app: a space per project, a named tab per terminal (§11.4) ----------

export interface HerdrSpace { id: string; name: string }

/** Herdr's layout (core document `herdr-app`) read with `hc connect` `doc.get`: this machine's spaces, window open or not. */
export function readSpaces(hc: Exe): Promise<HerdrSpace[]> {
  return new Promise((res, rej) => {
    const child = execFile(hc.command, [...hc.prefix, 'connect', '--json'], { timeout: 10_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, shell: false }, (e, stdout, stderr) => {
      for (const line of String(stdout).split('\n')) {
        let j: { id?: unknown; result?: { value?: { spaces?: unknown } | null }; error?: { message?: unknown } };
        try {
          j = JSON.parse(line);
        } catch {
          continue;
        }
        if (j.id !== 1) continue;
        if (j.error) return rej(new Error(`doc.get: ${String(j.error.message ?? 'error').slice(0, 200)}`));
        const spaces = j.result?.value?.spaces;
        return res(Array.isArray(spaces)
          ? spaces.flatMap((x) => (x && typeof x.id === 'string' && HERDR_ID_RE.test(x.id) && typeof x.name === 'string' ? [{ id: x.id, name: x.name }] : []))
          : []);
      }
      rej(new Error(e ? String(stderr || e.message).trim().slice(0, 300) : 'hc connect: no answer to doc.get'));
    });
    child.stdin?.on('error', () => {}); // hc gone before reading: its exit code says so
    child.stdin?.end(`${JSON.stringify({ id: 1, method: 'doc.get', params: { name: 'herdr-app' } })}\n`);
  });
}

/** `herdr-app <args>`: its JSON answer; `{error}` (exit 1) throws with herdr-app's message. */
function app(exe: Exe, args: string[]): Promise<Record<string, unknown>> {
  return new Promise((res, rej) => {
    execFile(exe.command, [...exe.prefix, ...args], { timeout: 15_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, shell: false }, (e, stdout, stderr) => {
      let j: Record<string, unknown> | null = null;
      try {
        j = JSON.parse(String(stdout));
      } catch {
        // not JSON: the error below
      }
      if (j && typeof j === 'object' && !j.error && !e) return res(j);
      rej(new Error(String(j?.error ?? (stderr || e?.message || stdout)).trim().slice(0, 300)));
    });
  });
}

/** A herdr-app command, its arguments as one JSON object. */
export const appDo = (exe: Exe, command: string, args: Record<string, unknown>) => app(exe, ['do', command, JSON.stringify(args)]);

/** Whether the window is open: `herdr-app status` talks to the running window and never opens one. */
export const windowOpen = (exe: Exe): Promise<boolean> => app(exe, ['status']).then(() => true, () => false);

export type SpaceResult =
  | { id: string; name: string; created: boolean; firstTab: string | null }
  | { id: null; name: string; reason: string };

/**
 * The space named `name`, best effort and never in the way of a launch: found in herdr's layout (window open or not),
 * else made with the window's `space.new` (focus false: the person stays where they are), else none and why.
 * `made`: the spaces this runner made, so a second launch within a minute finds one the layout may not list yet.
 */
export async function resolveSpace(hc: Exe, exe: Exe | null, name: string, folder: string, made?: Map<string, { id: string; at: number }>): Promise<SpaceResult> {
  let why: string;
  try {
    const spaces = await readSpaces(hc);
    const s = spaces.find((x) => x.name === name) ?? spaces.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (s) return { id: s.id, name: s.name, created: false, firstTab: null };
    why = `herdr has no space named "${name}"`;
  } catch (e) {
    why = `herdr's layout could not be read (${(e as Error).message})`;
  }
  const recent = made?.get(name);
  if (recent && recent.at > Date.now() - 60_000) return { id: recent.id, name, created: false, firstTab: null };
  if (!exe) return { id: null, name, reason: `${why}, and herdr-app is not installed beside hc to make it` };
  if (!(await windowOpen(exe))) return { id: null, name, reason: `${why}, and the herdr window is not open to make it` };
  try {
    // the window's own list too, before making one: the saved layout can lag behind it (or not be readable at all)
    const shown = await app(exe, ['ls']).then((l) => (Array.isArray(l.spaces) ? l.spaces : []), () => []);
    const s = shown.find((x) => x?.name === name && typeof x.id === 'string' && HERDR_ID_RE.test(x.id));
    if (s) return { id: s.id as string, name, created: false, firstTab: null };
    const r = await appDo(exe, 'space.new', { name, folder, focus: false });
    if (typeof r.space === 'string' && HERDR_ID_RE.test(r.space)) {
      made?.set(name, { id: r.space, at: Date.now() });
      return { id: r.space, name, created: true, firstTab: typeof r.tab === 'string' ? r.tab : null };
    }
    return { id: null, name, reason: `${why}, and space.new gave no space id` };
  } catch (e) {
    return { id: null, name, reason: `${why}, and herdr-app could not make it (${(e as Error).message})` };
  }
}

/** The tab of the window that shows `terminal` (`herdr-app ls`), or null. */
async function tabOf(exe: Exe, terminal: string): Promise<string | null> {
  const l = await app(exe, ['ls']);
  for (const sp of Array.isArray(l.spaces) ? l.spaces : []) {
    for (const tb of Array.isArray(sp?.tabs) ? sp.tabs : []) {
      if (typeof tb?.id === 'string' && Array.isArray(tb.terminals) && tb.terminals.some((t: { terminal?: unknown }) => t?.terminal === terminal)) return tb.id;
    }
  }
  return null;
}

/**
 * Once the window has adopted `terminal` (it does so on its own, from the herdr.space label): its tab gets `tabName`,
 * and the first tab of a space made for it (`space.new`'s shell) is closed. Focus never moves. Gives up after `tries`
 * looks a second apart (the window closed, or slow); returns the tab, or null.
 */
export async function nameTab(exe: Exe, terminal: string, tabName: string, closeTab: string | null, tries = 15): Promise<string | null> {
  for (let i = 0; i < tries; i++) {
    const tab = await tabOf(exe, terminal).catch(() => null);
    if (tab) {
      await appDo(exe, 'tab.rename', { id: tab, name: tabName });
      if (closeTab && closeTab !== tab) await appDo(exe, 'tab.close', { id: closeTab, confirmed: true });
      return tab;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return null;
}

// ---------- checked commands on the factory's own terminals (§12.4) ----------

/** A factory terminal: `bb-` and 1–29 of a-z 0-9 _ - (runner/options.ts hcTerminalName, hcCoordinatorName). */
export const HC_NAME_RE = /^bb-[a-z0-9_-]{1,29}$/;
/** Longer (or multi-line) text goes to a file in the terminal's .factory/inbox/ and the sent line points at it. */
export const HC_SEND_MAX = 500;

export type Checked = { ok: true; name: string; cwd: string | null; status: string | null } | { ok: false; reason: string };

/** `hc get <name> --json`: it must be that terminal, and the factory's (label owner=buildyboy). */
export async function checkTerminal(hc: Exe, name: string): Promise<Checked> {
  if (typeof name !== 'string' || !HC_NAME_RE.test(name)) return { ok: false, reason: `refused: ${JSON.stringify(name)} is not a factory terminal name (bb-…)` };
  let j: Record<string, unknown>;
  try {
    const out = await run(hc, ['get', name, '--json'], 15_000);
    j = JSON.parse(out.slice(out.indexOf('{')));
  } catch (e) {
    return { ok: false, reason: `no terminal ${name} (${(e as Error).message.slice(0, 200)})` };
  }
  const labels = j.labels && typeof j.labels === 'object' && !Array.isArray(j.labels) ? (j.labels as Record<string, unknown>) : null;
  if (j.name !== name) return { ok: false, reason: `refused: hc get ${name} answered another terminal (${JSON.stringify(j.name ?? null)})` };
  if (!labels || labels.owner !== 'buildyboy') return { ok: false, reason: `refused: terminal ${name} does not carry the label owner=buildyboy` };
  return { ok: true, name, cwd: s(j.cwd, 1000), status: s(j.status, 40) };
}

export async function hcKill(hc: Exe, name: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const c = await checkTerminal(hc, name);
  if (!c.ok) return c;
  try {
    await run(hc, ['kill', '--json', name], 30_000);
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: `hc kill failed: ${(e as Error).message.slice(0, 300)}` };
  }
}

/**
 * `hc send` to a factory terminal. A long or multi-line text is written to `<terminal cwd>/.factory/inbox/<n>.md` (the
 * cwd must be inside the allowed roots) and the line sent says to read it. `files` go under that `.factory/` first.
 */
export async function hcSend(hc: Exe, cmd: Pick<HcCommand, 'name' | 'text' | 'if' | 'files'>, roots: string[]): Promise<HcReport> {
  const c = await checkTerminal(hc, cmd.name);
  if (!c.ok) return { status: 'error', error: c.reason };
  const text = typeof cmd.text === 'string' ? cmd.text.replace(/\0/g, '').trim() : '';
  if (!text) return { status: 'error', error: 'nothing to send' };
  if (cmd.if !== undefined && cmd.if !== 'idle' && cmd.if !== 'working') return { status: 'error', error: `if: idle or working, not ${JSON.stringify(cmd.if)}` };
  let line = text;
  let inbox: string | null = null;
  if (text.length > HC_SEND_MAX || /[\r\n]/.test(text) || cmd.files?.length) {
    const where = checkCwd(c.cwd, roots);
    if (!where.ok) return { status: 'error', error: `cannot write the message file: the terminal's folder is not usable (${where.reason})` };
    try {
      writeFactoryFiles(where.cwd, cmd.files);
      if (text.length > HC_SEND_MAX || /[\r\n]/.test(text)) {
        const dir = join(where.cwd, '.factory', 'inbox');
        mkdirSync(dir, { recursive: true });
        const n = Math.max(0, ...readdirSync(dir).map((f) => /^(\d+)\.md$/.exec(f)?.[1]).filter(Boolean).map(Number)) + 1;
        writeFileSync(join(dir, `${n}.md`), `${text}\n`);
        inbox = `.factory/inbox/${n}.md`;
        line = `Read ${inbox}: a message from the factory. Act on it, then go on.`;
      }
    } catch (e) {
      return { status: 'error', error: `cannot write the message file: ${(e as Error).message}` };
    }
  }
  if (line.startsWith('-')) line = `Message: ${line}`;
  try {
    await run(hc, ['send', '--json', ...(cmd.if ? ['--if', cmd.if] : []), cmd.name, line], 60_000);
  } catch (e) {
    return { status: 'error', error: `not sent: ${(e as Error).message.slice(0, 300)}`, ...(inbox ? { result: { inbox } } : {}) };
  }
  return { status: 'done', result: { sent: true, ...(inbox ? { inbox } : {}) } };
}

/** The runner's `{type: 'hc'}` command. */
export async function runHcCommand(hc: Exe | null, cmd: HcCommand, roots: string[]): Promise<HcReport> {
  if (!hc) return { status: 'error', error: 'herdr (hc) is not installed on this machine' };
  if (cmd.op === 'kill') {
    const r = await hcKill(hc, cmd.name);
    return r.ok ? { status: 'done', result: { killed: true } } : { status: 'error', error: r.reason };
  }
  if (cmd.op === 'send') return hcSend(hc, cmd, roots);
  return { status: 'error', error: `unknown hc op ${JSON.stringify((cmd as { op?: unknown }).op)}` };
}
