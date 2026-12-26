import { Brush, Eraser, PaintBucket, Pipette, type LucideIcon } from 'lucide-react';
import { useT } from '../../i18n';
import { runAction, shortcutLabel } from '../actions';
import { RailContent, RailGroup, railButtonClass, RailSeparator, useRailLook } from '../RailParts';
import { Tip } from '../Tip';
import { useKeymapChanges } from '../useShortcutLabel';
import { paintTools, usePaint, type PaintTool } from './paintStore';
import { useWeightPaint, useWeightTarget } from './weightStore';

const toolIcons: Record<PaintTool, LucideIcon> = { brush: Brush, eraser: Eraser, picker: Pipette };

/** The tool rail of the paint workspace: the brush tools, and filling the active layer. */
export function PaintRail() {
  const tool = usePaint((s) => s.tool);
  const look = useRailLook();
  const t = useT();
  useKeymapChanges();
  const weightTarget = useWeightTarget();
  const weights = useWeightPaint((s) => s.target === 'weights') && weightTarget !== null;
  // The texture brush has nothing to do while weights are painted.
  if (weights) return null;
  return (
    <>
      <RailGroup role="radiogroup" label={t.paint.tools}>
        {paintTools.map((id) => {
          const title = t.paint.toolNames[id];
          const active = id === tool;
          return (
            <Tip key={id} label={title} shortcut={shortcutLabel(`paint.tool_${id}`)} side={look.side}>
              <button role="radio" aria-checked={active} aria-label={title} className={railButtonClass(active, look)} onClick={() => void runAction(`paint.tool_${id}`)}>
                <RailContent icon={toolIcons[id]} label={title} />
              </button>
            </Tip>
          );
        })}
      </RailGroup>
      <RailSeparator />
      <Tip label={t.paint.fill} shortcut={shortcutLabel('paint.fill')} side={look.side}>
        <button aria-label={t.paint.fill} className={railButtonClass(false, look)} onClick={() => void runAction('paint.fill')}>
          <RailContent icon={PaintBucket} label={t.paint.fill} size={16} />
        </button>
      </Tip>
    </>
  );
}
