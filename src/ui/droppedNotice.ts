// What of a file was dropped when a command read it (services.notices, registered in main.tsx). The message
// stays until closed: saving the opened document makes the loss permanent.
import type { NoticeService } from '../core/types';
import { getT } from '../i18n';
import { notifyInfo } from './toast';

export const droppedNotice: NoticeService = {
  droppedData({ dropped, name, rewritesFile }) {
    const t = getT().files;
    // Repairs alone lose no removed feature, so they are worded as what they are.
    const repaired = dropped.every((entry) => entry.kind === 'repaired');
    const hint = rewritesFile ? (repaired ? t.repairedHint : t.droppedHint) : repaired ? t.repairedHintUnchanged : t.droppedHintUnchanged;
    notifyInfo((repaired ? t.repairedTitle : t.droppedTitle)(name), [...dropped.map(t.dropped), hint].join(' '), 0);
  },
};
