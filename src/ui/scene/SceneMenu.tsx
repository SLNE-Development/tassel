// Menu entries of the asset tools (Add menu).
import { Boxes, Brush, Eraser, FilePlus2, Lasso, Package, PenTool, Sprout } from 'lucide-react';
import { useT } from '../../i18n';
import { ActionItem, MenuSeparator, Submenu } from '../menu';

export function SceneAddItems() {
  const t = useT();
  return (
    <>
      <MenuSeparator />
      <Submenu title={t.prefabs.menu} icon={Package}>
        <ActionItem id="assets.toggle" icon={Package} />
        <ActionItem id="assets.define_from_file" icon={FilePlus2} />
        <ActionItem id="assets.define_from_selection" icon={Boxes} />
        <MenuSeparator />
        <ActionItem id="scatter.open" icon={Sprout} />
        <ActionItem id="area.draw" icon={PenTool} />
        <MenuSeparator />
        <ActionItem id="instances.brush" icon={Brush} />
        <ActionItem id="instances.eraser" icon={Eraser} />
        <ActionItem id="instances.lasso" icon={Lasso} />
      </Submenu>
    </>
  );
}
