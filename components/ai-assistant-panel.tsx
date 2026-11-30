"use client";

// Settings panel for the AI DM assistant (lib/ai). One panel per connected
// Instagram account. Texts are plain strings on purpose (not t()), so upstream
// translation files stay untouched.
import { useEffect, useState } from "react";

interface AiSettingsData {
  enabled: boolean;
  systemPrompt: string;
  dailyLimit: number;
  canEdit: boolean;
  ai: { configured: boolean; provider: string | null; model: string | null };
}

export function AiAssistantPanel({
  accounts,
}: {
  accounts: Array<{ id: string; username: string }>;
}) {
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [data, setData] = useState<AiSettingsData | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    fetch(`/api/ai/settings?instagramAccountId=${encodeURIComponent(accountId)}`)
      .then((res) => res.json())
      .then((payload) => {
        if (cancelled) return;
        if (payload.success) {
          setData(payload.data);
          setMessage(null);
        } else {
          setData(null);
          setMessage(payload.error ?? "Could not load AI settings");
        }
      })
      .catch(() => !cancelled && setMessage("Could not load AI settings"));
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  if (!accounts.length) return null;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!data) return;
    setSaving(true);
    setMessage(null);
    const res = await fetch("/api/ai/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        instagramAccountId: accountId,
        enabled: data.enabled,
        systemPrompt: data.systemPrompt,
        dailyLimit: data.dailyLimit,
      }),
    }).catch(() => null);
    const payload = res ? await res.json().catch(() => null) : null;
    if (payload?.success) {
      setData({ ...data, ...payload.data });
      setMessage("Saved");
    } else {
      setMessage(payload?.error ?? "Could not save");
    }
    setSaving(false);
  }

  const disabled = !data?.canEdit || saving;

  return (
    <section className="panel rounded p-4 sm:p-6">
      <h2 className="text-base font-semibold mb-2">AI assistant</h2>
      <p className="text-sm text-muted mb-6">
        Answers DMs that no campaign matched. Campaigns always go first. It goes quiet for 12 hours
        in a thread after you reply by hand.
      </p>

      {accounts.length > 1 && (
        <select
          className="mb-4 w-full rounded border border-border bg-surface px-3 py-2 text-sm"
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
        >
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              @{a.username}
            </option>
          ))}
        </select>
      )}

      {data && (
        <form onSubmit={save} className="space-y-4">
          <p className="text-xs text-muted">
            {data.ai.configured
              ? `Provider: ${data.ai.provider} · ${data.ai.model}`
              : "No AI key on the server (AI_PROVIDER + key). The assistant stays silent; “ha” button resends still work."}
          </p>

          <label className="flex items-center gap-3 text-sm font-medium">
            <input
              type="checkbox"
              checked={data.enabled}
              disabled={disabled}
              onChange={(e) => setData({ ...data, enabled: e.target.checked })}
            />
            AI enabled for this account
          </label>

          <label className="block text-sm font-medium">
            Instructions (what you sell, prices, hours, tone)
            <textarea
              className="mt-1 w-full rounded border border-border bg-surface px-3 py-2 text-sm"
              rows={6}
              maxLength={4000}
              disabled={disabled}
              value={data.systemPrompt}
              onChange={(e) => setData({ ...data, systemPrompt: e.target.value })}
            />
          </label>

          <label className="block text-sm font-medium">
            Daily reply limit
            <input
              type="number"
              min={0}
              max={1000}
              className="mt-1 w-32 rounded border border-border bg-surface px-3 py-2 text-sm"
              disabled={disabled}
              value={data.dailyLimit}
              onChange={(e) => setData({ ...data, dailyLimit: Number(e.target.value) || 0 })}
            />
          </label>

          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={disabled}
              className="px-4 py-2 rounded text-sm font-medium transition-colors bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save"}
            </button>
            {!data.canEdit && <span className="text-xs text-muted">Only an owner or admin can change this.</span>}
          </div>
        </form>
      )}
      {message && <p className="mt-3 text-sm text-muted">{message}</p>}
    </section>
  );
}
