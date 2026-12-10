/* Live settings editors (Engine `settingEditor`).
 *
 * Each control carries `value` (effective), `startup` and `overridden`; writes send
 * the observed baseline as `expected` so a concurrent change surfaces as a 409
 * instead of being silently overwritten.
 */

import { useEffect, useRef, useState } from 'react';
import { useApi } from '@/core/session';
import { errorMessage } from '@/api/client';
import { commands } from '@/api/endpoints';
import { useUI } from '@/core/ui';
import type { SettingControl } from './types';

function display(value: unknown, control: SettingControl): string {
  if (control.choices && typeof value === 'string') return control.choices[value] ?? value;
  if (control.json) return JSON.stringify(value);
  return String(value);
}

export function SettingCard({
  control,
  onSaved,
}: {
  control: SettingControl;
  onSaved: () => void;
}) {
  const api = useApi();
  const { toast, setStatus } = useUI();
  const [expected, setExpected] = useState(control.value);
  const [draft, setDraft] = useState<string | boolean>(() =>
    control.boolean
      ? Boolean(control.value)
      : control.json
        ? JSON.stringify(control.value, null, 2)
        : String(control.value ?? ''),
  );
  const dirty = useRef(false);
  const [busy, setBusy] = useState(false);
  const inputId = `setting-${control.key}`;

  useEffect(() => {
    if (dirty.current || busy) return;
    setExpected(control.value);
    setDraft(
      control.boolean
        ? Boolean(control.value)
        : control.json
          ? JSON.stringify(control.value, null, 2)
          : String(control.value ?? ''),
    );
  }, [control.value, control.json, control.boolean, busy]);

  const write = async (value: unknown) => {
    if (busy) return;
    setBusy(true);
    try {
      await commands.updateSetting(api, { key: control.key, expected, value });
      dirty.current = false;
      toast(`${control.label}已更新`);
      onSaved();
    } catch (error) {
      if (error instanceof Error && 'status' in error && (error as { status: number }).status === 409) {
        dirty.current = false;
      }
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    try {
      const value = control.json
        ? JSON.parse(String(draft))
        : control.choices || control.text
          ? String(draft)
          : control.boolean
            ? Boolean(draft)
            : Number(draft);
      if (control.json && (value === null || typeof value !== 'object' || Array.isArray(value))) {
        throw new TypeError('Expected JSON object');
      }
      void write(value);
    } catch {
      setStatus('请输入有效的 JSON 对象。');
    }
  };

  const controlInputProps = {
    id: inputId,
    required: !control.text && !control.boolean,
    disabled: busy,
    min: control.min,
    max: control.max,
    step: control.integer ? 1 : 'any',
  };

  return (
    <article data-key={control.key}>
      <label htmlFor={inputId}>{control.label}</label>
      <small>{control.help}</small>
      <small>{`当前 ${display(control.value, control)} · 启动值 ${display(control.startup, control)}`}</small>
      <form onSubmit={submit}>
        {control.choices ? (
          <select
            {...controlInputProps}
            value={String(draft)}
            onChange={(event) => {
              dirty.current = true;
              setDraft(event.target.value);
            }}
          >
            {Object.entries(control.choices).map(([value, title]) => (
              <option key={value} value={value} disabled={(control.disabled_choices || []).includes(value)}>
                {title}
              </option>
            ))}
          </select>
        ) : control.json ? (
          <textarea
            {...controlInputProps}
            rows={4}
            value={String(draft)}
            onChange={(event) => {
              dirty.current = true;
              setDraft(event.target.value);
            }}
          />
        ) : control.boolean ? (
          <input
            type="checkbox"
            {...controlInputProps}
            checked={Boolean(draft)}
            onChange={(event) => {
              dirty.current = true;
              setDraft(event.target.checked);
            }}
          />
        ) : (
          <input
            type={control.text ? 'text' : 'number'}
            {...controlInputProps}
            value={String(draft)}
            onChange={(event) => {
              dirty.current = true;
              setDraft(event.target.value);
            }}
          />
        )}
        <button type="submit" disabled={busy}>
          应用
        </button>
        <button
          type="button"
          disabled={busy || !control.overridden}
          onClick={() => {
            dirty.current = false;
            void write(null);
          }}
        >
          恢复启动值
        </button>
      </form>
    </article>
  );
}
