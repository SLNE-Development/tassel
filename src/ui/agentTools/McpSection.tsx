import { invoke, isTauri } from '@tauri-apps/api/core';
import { Check, Copy, Eye, EyeOff, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { getMcpStatus, type McpStatus } from '../../bridge/mcp';
import { useT } from '../../i18n';
import { notifyError, notifySuccess } from '../toast';
import { Tip } from '../Tip';

const iconButton = 'flex size-7 shrink-0 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text';

/** Settings → AI and MCP: the server address and the access token (show, copy, regenerate). `bare`: without its own heading and frame (the settings page has them). */
export function McpSection({ bare = false }: { bare?: boolean } = {}) {
  const t = useT().agentTools.mcp;
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [visible, setVisible] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getMcpStatus()
      .then((s) => alive && setStatus(s))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const copy = (key: string, text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 1500);
    }, notifyError);
  };

  const regenerate = async () => {
    if (!window.confirm(t.regenerateConfirm)) return;
    try {
      const token = await invoke<string>('mcp_regenerate_token');
      setStatus((s) => (s ? { ...s, token } : s));
      setVisible(true);
      notifySuccess(t.regenerated);
    } catch (error) {
      notifyError(error);
    }
  };

  return (
    <section className={bare ? '' : 'border-t border-line px-5 pt-3.5 pb-4'}>
      {!bare && <h3 className="mb-2.5 font-display text-[calc(13px*var(--font-scale))] font-semibold text-text">{t.title}</h3>}
      {!isTauri() || !status ? (
        <p className="text-[calc(12.5px*var(--font-scale))] text-faint">{t.unavailable}</p>
      ) : (
        <div className="grid grid-cols-[minmax(0,10.5rem)_minmax(0,1fr)] items-center gap-x-4 gap-y-2.5">
          <span className="text-[calc(12.5px*var(--font-scale))] text-dim">{t.url}</span>
          <div className="flex min-w-0 items-center gap-1">
            <code className="min-w-0 flex-1 truncate font-mono text-[calc(12px*var(--font-scale))] text-text">{status.url}</code>
            <Tip label={t.copy}>
              <button aria-label={t.copy} className={iconButton} onClick={() => copy('url', status.url)}>
                {copied === 'url' ? <Check size={14} /> : <Copy size={14} strokeWidth={1.75} />}
              </button>
            </Tip>
          </div>
          <span className="text-[calc(12.5px*var(--font-scale))] text-dim">{t.token}</span>
          <div className="flex min-w-0 items-center gap-1">
            <code className="min-w-0 flex-1 truncate font-mono text-[calc(12px*var(--font-scale))] text-text select-all">{visible ? status.token : '•'.repeat(24)}</code>
            <Tip label={visible ? t.hide : t.show}>
              <button aria-label={visible ? t.hide : t.show} className={iconButton} onClick={() => setVisible((v) => !v)}>
                {visible ? <EyeOff size={14} strokeWidth={1.75} /> : <Eye size={14} strokeWidth={1.75} />}
              </button>
            </Tip>
            <Tip label={copied === 'token' ? t.copied : t.copy}>
              <button aria-label={t.copy} className={iconButton} onClick={() => copy('token', status.token)}>
                {copied === 'token' ? <Check size={14} /> : <Copy size={14} strokeWidth={1.75} />}
              </button>
            </Tip>
            <Tip label={t.regenerate}>
              <button aria-label={t.regenerate} className={iconButton} onClick={() => void regenerate()}>
                <RefreshCw size={14} strokeWidth={1.75} />
              </button>
            </Tip>
          </div>
          <span />
          <p className="text-[calc(11.5px*var(--font-scale))] leading-relaxed text-faint">{t.hint}</p>
        </div>
      )}
    </section>
  );
}
