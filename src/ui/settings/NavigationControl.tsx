import { useApp } from '../../app/store';
import { conflicts, mappingOf, navActions, navButtons, navigationPresets, navModifiers, type NavAction, type NavigationOwn } from '../../core/navigation';
import { useT } from '../../i18n';
import { dispatch } from '../actions';
import { PickMenu, Segmented } from '../controls';

const set = (changes: Record<string, unknown>) => void dispatch('preferences.set', changes);

/** The mouse navigation: a preset, and for "own" a button and a modifier key per camera movement. */
export function NavigationControl({ label }: { label: string }) {
  const t = useT().settings.navigation;
  const preset = useApp((s) => s.preferences.navigationPreset);
  const own = useApp((s) => s.preferences.navigationOwn);
  const clashes = preset === 'own' ? conflicts(mappingOf({ navigationPreset: preset, navigationOwn: own })) : [];
  const change = (action: NavAction, part: Partial<NavigationOwn[NavAction]>) => set({ navigationOwn: { ...own, [action]: { ...own[action], ...part } } });
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <Segmented label={label} value={preset} options={navigationPresets.map((value) => ({ value, title: t.presets[value] }))} onChange={(navigationPreset) => set({ navigationPreset })} />
      <p className="text-[calc(12px*var(--font-scale))] leading-snug text-faint">{t.presetText[preset]}</p>
      {preset === 'own' && (
        <div role="group" aria-label={t.mapping} className="flex flex-col gap-1.5">
          {navActions.map((action) => (
            <div key={action} className="flex items-center gap-2">
              <span className="w-[calc(6rem*var(--font-scale))] shrink-0 text-[calc(12.5px*var(--font-scale))] text-text">{t.actions[action]}</span>
              <div className="min-w-0 flex-1">
                <PickMenu
                  label={`${t.actions[action]}: ${t.button}`}
                  value={own[action].button}
                  options={navButtons.map((value) => ({ value, title: t.buttons[value] }))}
                  placeholder={t.button}
                  onChange={(button) => change(action, { button })}
                />
              </div>
              <div className="min-w-0 flex-1">
                <PickMenu
                  label={`${t.actions[action]}: ${t.modifier}`}
                  value={own[action].modifier}
                  options={navModifiers.map((value) => ({ value, title: t.modifiers[value] }))}
                  placeholder={t.modifier}
                  onChange={(modifier) => change(action, { modifier })}
                />
              </div>
            </div>
          ))}
          {clashes.map(([winner, loser]) => (
            <p key={`${winner}-${loser}`} role="alert" className="text-[calc(12px*var(--font-scale))] leading-snug text-danger">
              {t.conflict(t.actions[winner], t.actions[loser])}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
