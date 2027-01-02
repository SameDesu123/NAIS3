import { Copy, Eye, EyeOff, ExternalLink, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { mcpConfig, mcpLimits, mcpUrl, type McpState, type McpUpdate } from '@shared/mcp'
import { useT } from '../lib/i18n'
import { toast } from '../stores/toast-store'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog'
import { Input } from './ui/input'
import { Switch } from './ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'

type Confirmation = 'enable' | 'images' | 'rotate'
const limits = {
  port: 'ui.mcpPort',
  perRequest: 'ui.mcpRequest',
  pending: 'ui.mcpPending',
  hourly: 'ui.mcpHourly',
  daily: 'ui.mcpDaily',
  anlas: 'ui.mcpAnlas'
} as const

function LimitRow({
  name,
  value,
  busy,
  apply
}: {
  name: keyof typeof limits
  value: number
  busy: boolean
  apply: (n: number) => void
}): React.JSX.Element {
  const t = useT()
  const [draft, setDraft] = useState(String(value))
  const [min, max] = mcpLimits[name]
  const label = t(limits[name])
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        apply(Number(draft))
      }}
    >
      <label className="flex min-w-0 flex-1 items-center justify-between gap-2">
        {label}
        <Input
          type="number"
          required
          step={1}
          min={min}
          max={max}
          value={draft}
          className="h-7 w-24 shrink-0 text-right"
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>
      <Button
        size="sm"
        type="submit"
        disabled={busy || draft === String(value)}
        aria-label={t('ui.mcpApply', label)}
      >
        {t('ui.apply')}
      </Button>
    </form>
  )
}

export function McpSettingsSection(): React.JSX.Element {
  const t = useT()
  const [state, setState] = useState<McpState>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState('')
  const [client, setClient] = useState<Parameters<typeof mcpConfig>[0]>('claude')
  const [confirm, setConfirm] = useState<Confirmation>()
  const [agreed, setAgreed] = useState(false)
  const trigger = useRef<HTMLElement | null>(null)
  useEffect(() => {
    let active = true
    void window.nais
      .invoke('mcp:state', undefined)
      .then((value) => {
        if (active) setState(value)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [])
  async function update(change?: McpUpdate): Promise<void> {
    setBusy(true)
    if (change?.action === 'rotate' || change?.action === 'disable') setKey('')
    try {
      setState(
        change
          ? await window.nais.invoke('mcp:update', change)
          : await window.nais.invoke('mcp:state', undefined)
      )
    } catch {
      toast(t('ui.mcpSaveError'), 'error')
    } finally {
      setBusy(false)
    }
  }
  async function copy(kind: 'url' | 'key' | 'config'): Promise<void> {
    if (!state) return
    const port = state.settings.port
    setBusy(true)
    try {
      let text = mcpUrl(port)
      if (kind !== 'url') {
        const secret = await window.nais.invoke('mcp:key', undefined)
        text = kind === 'key' ? secret : mcpConfig(client, port, secret)
      }
      await navigator.clipboard.writeText(text)
      toast(t('ui.mcpCopied'), 'success')
    } catch {
      toast(t('ui.copyFailed'), 'error')
    } finally {
      setBusy(false)
    }
  }
  async function reveal(): Promise<void> {
    if (key) {
      setKey('')
      return
    }
    setBusy(true)
    try {
      setKey(await window.nais.invoke('mcp:key', undefined))
    } catch {
      toast(t('ui.mcpStorageError'), 'error')
    } finally {
      setBusy(false)
    }
  }
  function ask(kind: Confirmation): void {
    trigger.current = document.activeElement as HTMLElement
    setAgreed(false)
    setConfirm(kind)
  }
  function approve(): void {
    if (confirm === 'enable') void update({ action: 'enable', consent: true })
    if (confirm === 'images')
      void update({ action: 'permission', key: 'images', value: true, consent: true })
    if (confirm === 'rotate') void update({ action: 'rotate' })
    setConfirm(undefined)
  }
  if (!state)
    return (
      <p role="status" className="text-sm text-muted">
        {t(failed ? 'ui.mcpSaveError' : 'ui.loading')}
      </p>
    )
  const s = state.settings
  const permissions = [
    ['generation', t('ui.mcpGeneration'), t('ui.mcpGenerationHint')],
    ['images', t('ui.mcpImages'), t('ui.mcpImagesHint')],
    ['paid', t('ui.mcpPaid'), t('ui.mcpPaidHint')]
  ] as const
  const title =
    confirm === 'enable'
      ? t('ui.mcpNotice')
      : confirm === 'images'
        ? t('ui.mcpImages')
        : t('ui.mcpRotate')
  return (
    <div className="space-y-5 text-[13px] text-ink">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h3 className="font-medium">{t('ui.mcpServer')}</h3>
          <p role="status" className="mt-1 text-xs text-muted">
            {t(state.running ? 'ui.mcpRunning' : 'ui.mcpStopped')}
          </p>
        </div>
        <Switch
          aria-label={t('ui.mcpServer')}
          checked={s.enabled}
          disabled={busy}
          onCheckedChange={(value) =>
            value && !state.hasKey
              ? ask('enable')
              : void update(value ? { action: 'enable', consent: false } : { action: 'disable' })
          }
        />
      </div>
      {state.error && (
        <p role="alert" className="text-xs text-danger">
          {t(
            state.error === 'storage'
              ? 'ui.mcpStorageError'
              : state.error === 'listen'
                ? 'ui.mcpListenError'
                : 'ui.mcpSaveError'
          )}
        </p>
      )}
      <div className="space-y-3 rounded-xl border border-line bg-surface-2/40 p-3">
        <LimitRow
          key={s.port}
          name="port"
          value={s.port}
          busy={busy}
          apply={(value) => void update({ action: 'limit', key: 'port', value })}
        />
        {state.hasKey && (
          <>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 select-text break-all text-xs">{mcpUrl(s.port)}</code>
              <Button
                size="sm"
                aria-label={t('ui.mcpCopyUrl')}
                disabled={busy || !state.running}
                onClick={() => void copy('url')}
              >
                <Copy size={13} />
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <span className="mr-auto font-medium">{t('ui.mcpKey')}</span>
              <Button
                size="sm"
                disabled={busy}
                aria-label={t(key ? 'ui.mcpMask' : 'ui.mcpReveal')}
                onClick={() => void reveal()}
              >
                {key ? <EyeOff size={13} /> : <Eye size={13} />}
              </Button>
              <Button
                size="sm"
                disabled={busy}
                aria-label={t('ui.mcpCopyKey')}
                onClick={() => void copy('key')}
              >
                <Copy size={13} />
              </Button>
              <Button size="sm" disabled={busy} onClick={() => ask('rotate')}>
                {t('ui.mcpRotate')}
              </Button>
            </div>
            <code className="block select-text break-all text-xs text-muted">
              {key || 'nais3_••••••••••••••••••'}
            </code>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={client} onValueChange={(v) => setClient(v as typeof client)}>
                <SelectTrigger aria-label={t('ui.mcpClient')} className="min-w-32 flex-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="claude">Claude Code</SelectItem>
                  <SelectItem value="codex">Codex</SelectItem>
                  <SelectItem value="cursor">Cursor</SelectItem>
                </SelectContent>
              </Select>
              <Button
                size="sm"
                disabled={busy || !state.running}
                onClick={() => void copy('config')}
              >
                {t('ui.mcpCopyConfig')}
              </Button>
            </div>
            <p className="text-xs text-muted">{t('ui.mcpSecretHint')}</p>
          </>
        )}
        <a
          className="inline-flex items-center gap-1 text-xs underline"
          href="https://github.com/sunanakgo/NAIS3/blob/main/docs/mcp.md"
          target="_blank"
          rel="noreferrer"
        >
          {t('ui.mcpGuide')}
          <ExternalLink size={12} />
        </a>
      </div>
      {state.hasKey && (
        <>
          <section className="space-y-3">
            <h3 className="font-semibold">{t('ui.mcpPermissions')}</h3>
            {permissions.map(([name, label, hint]) => (
              <div key={name} className="flex items-center justify-between gap-5">
                <div>
                  {label}
                  <p className="mt-0.5 text-xs text-muted" id={'mcp-' + name}>
                    {hint}
                  </p>
                </div>
                <Switch
                  aria-label={label}
                  aria-describedby={'mcp-' + name}
                  disabled={busy}
                  checked={s[name]}
                  onCheckedChange={(value) =>
                    name === 'images' && value
                      ? ask('images')
                      : void update({ action: 'permission', key: name, value })
                  }
                />
              </div>
            ))}
          </section>
          <section className="space-y-2 border-t border-line pt-4">
            <h3 className="font-semibold">{t('ui.mcpLimits')}</h3>
            {(['perRequest', 'pending', 'hourly', 'daily', 'anlas'] as const).map((name) => (
              <LimitRow
                key={name + s[name]}
                name={name}
                value={s[name]}
                busy={busy}
                apply={(value) => void update({ action: 'limit', key: name, value })}
              />
            ))}
            <p className="text-xs text-muted">{t('ui.mcpBudgetHint')}</p>
          </section>
          <section className="space-y-2 border-t border-line pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="mr-auto font-semibold">{t('ui.mcpActivity')}</h3>
              <Button
                size="sm"
                disabled={busy}
                aria-label={t('ui.mcpReload')}
                onClick={() => void update()}
              >
                <RefreshCw size={13} />
              </Button>
              <Button
                size="sm"
                disabled={busy || !state.running}
                onClick={() => void update({ action: 'stopJobs' })}
              >
                {t('ui.mcpStopJobs')}
              </Button>
            </div>
            <p className="text-xs text-muted">
              {t('ui.mcpUsage', state.usage.daily, state.usage.anlas)}
            </p>
            <ol className="space-y-1 text-xs">
              {state.activity.map((event, index) => (
                <li key={index} className="flex flex-wrap gap-2">
                  <span>{new Date(event.at).toLocaleTimeString()}</span>
                  <code>{event.tool}</code>
                  {event.count !== undefined && (
                    <span>
                      × {event.count} · ~{event.cost} Anlas
                    </span>
                  )}
                  <span className="ml-auto">{t(event.ok ? 'ui.mcpOk' : 'ui.mcpFailed')}</span>
                </li>
              ))}
            </ol>
          </section>
        </>
      )}
      <Dialog
        open={!!confirm}
        onOpenChange={(open) => {
          if (!open) setConfirm(undefined)
        }}
      >
        <DialogContent
          className="flex max-h-[85dvh] max-w-[520px] flex-col gap-4 p-5"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            trigger.current?.focus()
          }}
        >
          <DialogTitle className="pr-6">{title}</DialogTitle>
          <DialogDescription
            className="min-h-0 overflow-y-auto whitespace-pre-line pr-2 text-[13px] leading-relaxed"
            tabIndex={0}
          >
            {t(
              confirm === 'enable'
                ? 'ui.mcpNoticeBody'
                : confirm === 'images'
                  ? 'ui.mcpImageNotice'
                  : 'ui.mcpRotateNotice'
            )}
          </DialogDescription>
          {confirm !== 'rotate' && (
            <label className="flex items-start gap-2 text-[13px]">
              <input
                type="checkbox"
                checked={agreed}
                onChange={(e) => setAgreed(e.target.checked)}
                className="mt-1 shrink-0"
              />
              {t('ui.mcpAgree')}
            </label>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button onClick={() => setConfirm(undefined)}>{t('ui.cancel')}</Button>
            <Button
              variant={confirm === 'rotate' ? 'danger' : 'accent'}
              disabled={busy || (!agreed && confirm !== 'rotate')}
              onClick={approve}
            >
              {t(confirm === 'rotate' ? 'ui.mcpRotate' : 'ui.mcpAllow')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
