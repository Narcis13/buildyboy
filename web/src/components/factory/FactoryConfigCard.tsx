// Settings → Factory: the factory's global values, the gate round limit, how long integrated packages stay on the
// board, and how agents are started when a launch does not say (SPEC §11.4: model, --chrome, the herdr space). Everything per repository (machine, checkout, line file, limits, models, allocation) lives on each project's
// Setup tab (SPEC §12.9).
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LAUNCH_DEFAULTS, type FactoryConfig, type FactoryLaunchDefaults } from '../../../../shared/factory.ts';
import { api } from '../../lib/api.ts';
import { Link } from '../../lib/router.tsx';
import { Field, inputClass, NumberField, SaveButton, SectionCard } from '../settings/bits.tsx';

/** archive_done_after_hours when unset (server/factory/projects.ts) */
const DEFAULT_ARCHIVE_HOURS = 24;
/** server/factory/config.ts launchDefaultsSchema */
const MODEL_RE = /^(\w[\w.:[\]-]*)?$/;

function Check({ id, label, checked, onChange }: { id: string; label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label htmlFor={id} className="flex min-h-[44px] items-center gap-3">
      <input id={id} type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--bb-accent)]" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={id} />
      <span>{label}</span>
    </label>
  );
}

export function FactoryConfigCard() {
  const qc = useQueryClient();
  const cfg = useQuery({ queryKey: ['factory-config'], queryFn: () => api.get<FactoryConfig>('/api/factory/config') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<{ archive_done_after_hours: number | null }>('/api/settings') });
  const [maxRounds, setMaxRounds] = useState<number | null>(3);
  const [archiveHours, setArchiveHours] = useState<number | null>(DEFAULT_ARCHIVE_HOURS);
  const [launch, setLaunch] = useState<FactoryLaunchDefaults>(LAUNCH_DEFAULTS);
  const set = (v: Partial<FactoryLaunchDefaults>) => setLaunch((l) => ({ ...l, ...v }));
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (cfg.data && settings.data && !loaded) {
      setMaxRounds(cfg.data.maxRounds);
      setArchiveHours(settings.data.archive_done_after_hours ?? DEFAULT_ARCHIVE_HOURS);
      setLaunch(cfg.data.launch ?? LAUNCH_DEFAULTS);
      setLoaded(true);
    }
  }, [cfg.data, settings.data, loaded]);
  const save = useMutation({
    mutationFn: async () => {
      // PUT /api/factory/config still carries §11.7's per-repo list (now the projects' legacy fields): send it back as
      // the server has it right now, so saving the round limit never touches a project
      const fresh = await api.get<FactoryConfig>('/api/factory/config');
      const c = await api.put<FactoryConfig>('/api/factory/config', { maxRounds: maxRounds ?? 3, repos: fresh.repos, launch: { ...launch, coordinatorModel: launch.coordinatorModel?.trim() || null, herdrSpace: launch.herdrSpace.trim() } });
      await api.put('/api/settings', { archive_done_after_hours: archiveHours });
      return c;
    },
    onSuccess: (c) => {
      setMaxRounds(c.maxRounds);
      if (c.launch) setLaunch(c.launch);
      qc.setQueryData(['factory-config'], c);
      qc.invalidateQueries({ queryKey: ['settings'] });
      qc.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
  const badRounds = maxRounds == null || maxRounds < 1 || !Number.isInteger(maxRounds);
  const badHours = archiveHours != null && (archiveHours < 0 || !Number.isFinite(archiveHours));
  const badModel = !MODEL_RE.test(launch.coordinatorModel?.trim() ?? '');
  const badSpace = !launch.herdrSpace.trim();
  return (
    <SectionCard
      title="Factory: gates, archive and launches"
      hint={
        <>
          The factory's global values. Where each project's line runs, its limits, models and resources are on its Setup tab in{' '}
          <Link to="/projects" className="text-accent underline" data-testid="fc-projects-link">Projects</Link>.
        </>
      }
      testId="settings-factory-config"
    >
      {(cfg.isLoading || settings.isLoading) && <div className="text-muted">Loading…</div>}
      {cfg.error && <div role="alert" className="text-error">Could not load the config: {(cfg.error as Error).message}</div>}
      {loaded && (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Max gate rounds" htmlFor="fc-max-rounds" hint="A package that fails its last round is blocked until you approve one more. A project can override it.">
              <NumberField id="fc-max-rounds" value={maxRounds} onChange={setMaxRounds} min={1} placeholder="3" />
            </Field>
            <Field label="Archive done after (hours)" htmlFor="fc-archive-hours" hint="Integrated packages leave the board for their project's Done tab. 0 keeps them until you archive them.">
              <NumberField id="fc-archive-hours" value={archiveHours} onChange={setArchiveHours} min={0} placeholder={String(DEFAULT_ARCHIVE_HOURS)} />
            </Field>
          </div>
          <h3 className="mt-2 font-semibold">Launches</h3>
          <p className="text-sm text-muted">What an agent starts with when its launch does not say. --chrome is for herdr (interactive) launches; the conductor's workers follow their line's worker.chrome.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Coordinator model" htmlFor="fc-coord-model" hint="For a coordinator launched without one. Empty: claude's own default.">
              <input id="fc-coord-model" className={inputClass} value={launch.coordinatorModel ?? ''} placeholder="claude's default" onChange={(e) => set({ coordinatorModel: e.target.value })} data-testid="fc-coord-model" />
            </Field>
            <div>
              <Check id="fc-coord-chrome" label="Coordinators start with --chrome" checked={launch.coordinatorChrome} onChange={(v) => set({ coordinatorChrome: v })} />
              <Check id="fc-worker-chrome" label="Workers start with --chrome" checked={launch.workerChrome} onChange={(v) => set({ workerChrome: v })} />
            </div>
          </div>
          <Check id="fc-herdr-visible" label="Show herdr terminals in the herdr app" checked={launch.herdrVisible} onChange={(v) => set({ herdrVisible: v })} />
          <Field label="Herdr space" htmlFor="fc-herdr-space" hint="The space each terminal opens in, in a tab named after its package or coordinator. {project} is the project's name; a coordinator's is the project whose checkout holds its folder, else the folder's name.">
            <input id="fc-herdr-space" className={inputClass} value={launch.herdrSpace} placeholder="{project}" disabled={!launch.herdrVisible} onChange={(e) => set({ herdrSpace: e.target.value })} data-testid="fc-herdr-space" />
          </Field>
          {badRounds && <div className="text-waiting">Gate rounds is a whole number, at least 1.</div>}
          {badHours && <div className="text-waiting">The archive delay is 0 or more hours.</div>}
          {badModel && <div className="text-waiting">A model name is letters, digits and . : [ ] - (opus, sonnet, claude-opus-5-5).</div>}
          {badSpace && <div className="text-waiting">Name the herdr space, for example {'{project}'}.</div>}
          <SaveButton testId="fc-save" pending={save.isPending} error={save.error as Error | null} disabled={badRounds || badHours || badModel || badSpace} onSave={() => save.mutate()} />
        </>
      )}
    </SectionCard>
  );
}
