import { Blend, Brush, Copy, Eraser, Move, PaintBucket, Pipette, Shapes, SquareDashed, type LucideIcon } from 'lucide-react';
import { useT } from '../../i18n';
import { formatCombo } from '../actions';
import { RailContent, RailGroup, railButtonClass, useRailLook } from '../RailParts';
import { Tip } from '../Tip';
import { pixelTools, usePixel, type PixelTool } from './pixelStore';

const toolIcons: Record<PixelTool, LucideIcon> = {
  brush: Brush,
  eraser: Eraser,
  fill: PaintBucket,
  shape: Shapes,
  gradient: Blend,
  select: SquareDashed,
  move: Move,
  copy: Copy,
  picker: Pipette,
};

/** Shortcut hints shown in the tooltips; the actions in pixelActions.ts own the real bindings. */
const toolKeys: Record<PixelTool, string> = { brush: 'B', eraser: 'E', fill: 'G', shape: 'U', gradient: 'Shift+G', select: 'M', move: 'V', copy: 'C', picker: 'I' };

/** The tool rail of the pixel paint workspace. */
export function PixelRail() {
  const tool = usePixel((s) => s.tool);
  const look = useRailLook();
  const t = useT().pixel.panel;
  return (
    <RailGroup role="radiogroup" label={t.tools}>
      {pixelTools.map((id) => {
        const title = t.toolNames[id];
        const active = id === tool;
        const keys = id === 'picker' ? `${formatCombo(toolKeys[id])} / ${formatCombo('Alt')}` : formatCombo(toolKeys[id]);
        return (
          <Tip key={id} label={title} shortcut={keys} side={look.side}>
            <button role="radio" aria-checked={active} aria-label={title} className={railButtonClass(active, look)} onClick={() => usePixel.setState({ tool: id })}>
              <RailContent icon={toolIcons[id]} label={title} />
            </button>
          </Tip>
        );
      })}
    </RailGroup>
  );
}
