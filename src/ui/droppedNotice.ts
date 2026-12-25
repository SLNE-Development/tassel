// What of a file was dropped when a command read it (services.notices, registered in main.tsx). The message
// stays until closed: saving the opened document makes the loss permanent.
import type { NoticeService } from '../core/types';
import { getT } from '../i18n';
import { notifyInfo } from './toast';

export const droppedNotice: NoticeService = {
  droppedData({ dropped, name, rewritesFile }) {
    const t = getT().files;
    notifyInfo(t.droppedTitle(name), [...dropped.map(t.dropped), rewritesFile ? t.droppedHint : t.droppedHintUnchanged].join(' '), 0);
  },
};
