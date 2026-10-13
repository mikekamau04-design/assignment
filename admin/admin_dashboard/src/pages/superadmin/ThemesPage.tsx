import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import { DataTable } from '../../components/DataTable';
import { ActionDialog } from '../../components/Modal';
import { Button, Card, ErrorBox, Field, Loading, PageHeader, StatusBadge } from '../../components/ui';
import { dateTime } from '../../lib/format';

type Colors = Record<'primaryColor' | 'secondaryColor' | 'accentColor' | 'buttonColor' | 'textColor' | 'backgroundColor', string>;
interface Overview {
  policy: { allowCustomColors: boolean; allowBackgroundColor: boolean; minContrastRatio: number };
  presets: { id: number; name: string; isDefault: boolean; isActive: boolean; colors: Colors }[];
  vendorThemes: {
    shopId: string;
    shopName: string;
    preset: string | null;
    colors: Colors;
    passes: boolean;
    isDisabled: boolean;
    disabledReason: string | null;
    updatedAt: string;
  }[];
}

const FIELDS: [keyof Colors, string][] = [
  ['primaryColor', 'Primary'],
  ['secondaryColor', 'Cards'],
  ['accentColor', 'Accent'],
  ['buttonColor', 'Buttons'],
  ['textColor', 'Text'],
  ['backgroundColor', 'Background'],
];

/** A small preview of how a theme looks: real text on the real background. */
function Swatch({ colors }: { colors: Colors }) {
  return (
    <div className="theme-swatch" style={{ background: colors.backgroundColor, color: colors.textColor, borderColor: colors.secondaryColor }}>
      <span style={{ background: colors.primaryColor }} className="theme-swatch__bar" />
      <span>Aa</span>
      <span className="theme-swatch__btn" style={{ background: colors.buttonColor }} />
      <span className="theme-swatch__dot" style={{ background: colors.accentColor }} />
    </div>
  );
}

type Dialog =
  | { kind: 'policy' }
  | { kind: 'preset'; id?: number }
  | { kind: 'default'; id: number; name: string }
  | { kind: 'shop'; action: 'disable' | 'enable' | 'reset'; shopId: string; shopName: string }
  | null;

export function ThemesPage() {
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [policy, setPolicy] = useState<Overview['policy'] | null>(null);
  const [preset, setPreset] = useState<{ name: string; colors: Colors; isActive: boolean }>({ name: '', colors: {} as Colors, isActive: true });
  const q = useQuery({ queryKey: ['sa-themes'], queryFn: () => api.get<Overview>('/super-admin/themes') });
  const refresh = () => qc.invalidateQueries({ queryKey: ['sa-themes'] });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  const defaultPreset = d.presets.find((p) => p.isDefault);

  return (
    <>
      <PageHeader
        title="Shop themes"
        subtitle="What vendors may customise, the ready-made presets, and every shop’s theme. Readability (contrast) rules always apply."
      />

      <Card title="What vendors may change" actions={<Button onClick={() => (setPolicy(d.policy), setDialog({ kind: 'policy' }))}>Change rules</Button>}>
        <ul className="plain-list">
          <li>
            Custom colours: <strong>{d.policy.allowCustomColors ? 'allowed' : 'presets only'}</strong>
          </li>
          <li>
            Changing the background colour: <strong>{d.policy.allowBackgroundColor ? 'allowed' : 'not allowed'}</strong>
          </li>
          <li>
            Minimum text contrast: <strong>{d.policy.minContrastRatio}:1</strong> <span className="muted small">(WCAG AA is 4.5:1; never below 3:1)</span>
          </li>
        </ul>
      </Card>

      <Card
        title="Presets"
        actions={
          <Button
            variant="primary"
            onClick={() => (setPreset({ name: '', colors: { ...(defaultPreset?.colors ?? ({} as Colors)) }, isActive: true }), setDialog({ kind: 'preset' }))}
          >
            New preset
          </Button>
        }
      >
        <div className="preset-grid">
          {d.presets.map((p) => (
            <div key={p.id} className={p.isActive ? 'preset' : 'preset preset--off'}>
              <Swatch colors={p.colors} />
              <div>
                <strong>{p.name}</strong> {p.isDefault && <StatusBadge status="ACTIVE" text="Platform default" />}{' '}
                {!p.isActive && <StatusBadge status="INACTIVE" text="Hidden" />}
              </div>
              <div className="row-actions">
                <Button
                  variant="ghost"
                  onClick={() => (setPreset({ name: p.name, colors: { ...p.colors }, isActive: p.isActive }), setDialog({ kind: 'preset', id: p.id }))}
                >
                  Edit
                </Button>
                {!p.isDefault && p.isActive && (
                  <Button variant="ghost" onClick={() => setDialog({ kind: 'default', id: p.id, name: p.name })}>
                    Make default
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      </Card>

      <Card title="Shop themes">
        <DataTable
          rows={d.vendorThemes}
          rowKey={(t) => t.shopId}
          empty="No shop has customised its theme yet: all show the platform default."
          columns={[
            { key: 'look', header: '', width: '84px', render: (t) => <Swatch colors={t.colors} /> },
            { key: 'shop', header: 'Shop', render: (t) => <strong>{t.shopName}</strong> },
            { key: 'preset', header: 'Based on', render: (t) => t.preset ?? 'Custom' },
            {
              key: 'status',
              header: 'Status',
              render: (t) =>
                t.isDisabled ? (
                  <>
                    <StatusBadge status="SUSPENDED" text="Disabled" />
                    <div className="muted small">{t.disabledReason}</div>
                  </>
                ) : (
                  <StatusBadge status={t.passes ? 'ACTIVE' : 'PENDING'} text={t.passes ? 'Readable' : 'Check contrast'} />
                ),
            },
            { key: 'updated', header: 'Changed', render: (t) => dateTime(t.updatedAt) },
            {
              key: 'act',
              header: '',
              align: 'right',
              render: (t) => (
                <span className="row-actions">
                  <Button variant="ghost" onClick={() => setDialog({ kind: 'shop', action: 'reset', shopId: t.shopId, shopName: t.shopName })}>
                    Reset
                  </Button>
                  {t.isDisabled ? (
                    <Button variant="ghost" onClick={() => setDialog({ kind: 'shop', action: 'enable', shopId: t.shopId, shopName: t.shopName })}>
                      Enable
                    </Button>
                  ) : (
                    <Button variant="ghost" onClick={() => setDialog({ kind: 'shop', action: 'disable', shopId: t.shopId, shopName: t.shopName })}>
                      Disable
                    </Button>
                  )}
                </span>
              ),
            },
          ]}
        />
      </Card>

      {dialog?.kind === 'policy' && policy && (
        <ActionDialog
          title="What vendors may change"
          confirmText="Save rules"
          extra={
            <>
              <label className="checkbox">
                <input type="checkbox" checked={policy.allowCustomColors} onChange={(e) => setPolicy({ ...policy, allowCustomColors: e.target.checked })} />{' '}
                Vendors may pick their own colours
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={policy.allowBackgroundColor}
                  onChange={(e) => setPolicy({ ...policy, allowBackgroundColor: e.target.checked })}
                />{' '}
                Vendors may change the background colour
              </label>
              <Field label="Minimum text contrast (ratio)" hint="4.5 meets WCAG AA for normal text. The API refuses anything under 3.">
                {(id) => (
                  <input
                    id={id}
                    type="number"
                    min={3}
                    max={21}
                    step={0.1}
                    value={policy.minContrastRatio}
                    onChange={(e) => setPolicy({ ...policy, minContrastRatio: Number(e.target.value) })}
                  />
                )}
              </Field>
            </>
          }
          onConfirm={(reason) => api.put('/super-admin/themes/policy', { policy, reason }).then(refresh)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'preset' && (
        <ActionDialog
          title={dialog.id ? `Edit ${preset.name}` : 'New preset'}
          confirmText="Save preset"
          reason={dialog.id ? 'optional' : 'none'}
          extra={
            <>
              <Field label="Name">{(id) => <input id={id} value={preset.name} onChange={(e) => setPreset({ ...preset, name: e.target.value })} />}</Field>
              <div className="color-grid">
                {FIELDS.map(([k, text]) => (
                  <label key={k} className="color-field">
                    <input
                      type="color"
                      value={preset.colors[k] ?? '#000000'}
                      onChange={(e) => setPreset({ ...preset, colors: { ...preset.colors, [k]: e.target.value.toUpperCase() } })}
                    />
                    {text}
                  </label>
                ))}
              </div>
              <Swatch colors={preset.colors} />
              {dialog.id && (
                <label className="checkbox">
                  <input type="checkbox" checked={preset.isActive} onChange={(e) => setPreset({ ...preset, isActive: e.target.checked })} /> Offered to vendors
                </label>
              )}
              <p className="muted small">The colours must pass the contrast rules, or the preset is refused with suggestions.</p>
            </>
          }
          onConfirm={(reason) =>
            (dialog.id
              ? api.patch(`/super-admin/themes/presets/${dialog.id}`, {
                  name: preset.name,
                  colors: preset.colors,
                  isActive: preset.isActive,
                  ...(reason ? { reason } : {}),
                })
              : api.post('/super-admin/themes/presets', { name: preset.name, colors: preset.colors })
            ).then(refresh)
          }
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'default' && (
        <ActionDialog
          title={`Make "${dialog.name}" the platform default`}
          confirmText="Make default"
          reason="optional"
          description="Shops without their own theme (and disabled ones) will show it."
          onConfirm={(reason) => api.patch(`/super-admin/themes/presets/${dialog.id}`, { isDefault: true, ...(reason ? { reason } : {}) }).then(refresh)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'shop' && (
        <ActionDialog
          title={`${dialog.action === 'disable' ? 'Disable' : dialog.action === 'enable' ? 'Enable' : 'Reset'} the theme of ${dialog.shopName}`}
          danger={dialog.action !== 'enable'}
          confirmText={dialog.action === 'disable' ? 'Disable theme' : dialog.action === 'enable' ? 'Enable' : 'Reset theme'}
          description={
            dialog.action === 'disable'
              ? 'The shop shows the platform default and the vendor cannot change it until you enable it. The vendor sees your reason.'
              : dialog.action === 'reset'
                ? 'The shop goes back to the platform default; the vendor may choose again.'
                : undefined
          }
          onConfirm={(reason) => api.post(`/super-admin/themes/shops/${dialog.shopId}/${dialog.action}`, { reason }).then(refresh)}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}
