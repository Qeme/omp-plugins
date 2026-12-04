import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

// Quota bars in the status line, e.g.
//   session ░░░░░ 1% 4h · weekly ██░░░ 24% 2d
// omp's usage reports cover Anthropic; its ollama provider deliberately returns no limits
// ("no standalone quota API"), so ollama-cloud is read from /api/balance here.
const WIDTH = 5;
const ANIM_MS = 120; // one highlight step across the filled cells
const DATA_MS = 3_000; // both endpoints allow 10 req/min
const RETRY_MS = 1_500; // first retry after a failed or empty fetch
const RETRY_MAX_MS = 15_000; // backoff ceiling while the fetch keeps failing
const EASE = 0.35; // fraction of the remaining distance covered per animation tick

interface Bar {
  provider: string;
  label: string;
  used: number; // 0..1
  resetsAt?: number;
}

interface UsageLimit {
  scope?: { modelId?: string };
  window?: { id?: string; resetsAt?: number };
  amount?: { usedFraction?: number };
}

interface UsageReport {
  provider?: string;
  limits?: UsageLimit[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

// Compact: one unit only, no minutes under an hour.
const until = (ms: number): string => {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m >= 1440 ? `${Math.floor(m / 1440)}d` : m >= 60 ? `${Math.floor(m / 60)}h` : `${m}m`;
};

const at = (iso: unknown): number | undefined => {
  const t = typeof iso === "string" ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(t) ? t : undefined;
};

// Prefer account-wide windows: per-model limits would repeat the same bar per model.
// Labels stay bare; the active model's provider is filtered in before painting.
function usedBars(reports: UsageReport[]): Bar[] {
  const bars: Bar[] = [];
  for (const report of reports) {
    const seen = new Set<string>();
    for (const { scope, window, amount } of report.limits ?? []) {
      const id = window?.id;
      const used = amount?.usedFraction;
      if (typeof used !== "number" || !id || scope?.modelId || seen.has(id)) continue;
      seen.add(id);
      bars.push({ provider: report.provider ?? "?", label: id, used, resetsAt: window?.resetsAt });
    }
  }
  return bars;
}

// ollama: current plans report USD credits, legacy plans report remaining-percent windows.
// Labels name the window: ollama has no 5h/7d ids to fall back on.
function ollamaBars(balance: unknown): Bar[] {
  if (!isRecord(balance) || !isRecord(balance.included)) return [];
  const { included } = balance;
  const window = (label: string, limit: unknown): Bar | undefined => {
    if (!isRecord(limit) || typeof limit.remaining_percent !== "number") return undefined;
    return { provider: "ollama-cloud", label, used: 1 - limit.remaining_percent / 100, resetsAt: at(limit.resets_at) };
  };
  const session = window("session", included.session);
  const weekly = window("weekly", included.weekly);
  if (session && weekly) return [session, weekly];
  const { balance_usd: left, allowance_usd: allowance, period } = included;
  if (typeof left === "number" && typeof allowance === "number" && allowance > 0) {
    const resetsAt = isRecord(period) ? at(period.until) : undefined;
    return [{ provider: "ollama-cloud", label: "credit", used: 1 - left / allowance, resetsAt }];
  }
  return [];
}

// A moving bright cell inside the filled track plus an eased fill, so the bar reads as
// live instead of as a number that jumps once a minute. Bars are dropped from the end when
// the caller's column budget cannot hold them: the status segment is dropped whole, not clipped.
function paint(bars: Bar[], shown: Map<string, number>, frame: number, now: number, budget = Infinity): string | undefined {
  if (!bars.length) return undefined;
  const parts: string[] = [];
  let used = 0;
  for (const bar of bars) {
    const target = Math.min(Math.max(bar.used, 0), 1);
    const current = shown.get(bar.label) ?? 0;
    const eased = current + (target - current) * EASE;
    shown.set(bar.label, eased);
    const pct = Math.round(eased * 100);
    const filled = Math.round(eased * WIDTH);
    // Same thresholds as the built-in usage segment: >=80 error (red), >=50 warning (yellow), else green.
    // Colour follows the reported value, not the easing, or a red bar flashes green while it ramps up.
    const reported = Math.round(target * 100);
    const color = reported >= 80 ? 31 : reported >= 50 ? 33 : 32;
    const head = filled > 0 ? ((frame % filled) + filled - 1) % filled : -1;
    let track = "";
    for (let i = 0; i < filled; i++) {
      track += i === 0 ? `\x1b[${color}m█` : `\x1b[${i === head ? color + 60 : color}m█`;
    }
    const left = bar.resetsAt ? ` ${until(bar.resetsAt - now)}` : "";
    const plain = `${bar.label} ${"█".repeat(filled)}${"░".repeat(WIDTH - filled)} ${pct}%${left}`;
    if (used + plain.length + (parts.length > 0 ? 3 : 0) > budget) break;
    used += plain.length + (parts.length > 0 ? 3 : 0);
    parts.push(
      `${bar.label} \x1b[${color}m${track}\x1b[39m\x1b[2m${"░".repeat(WIDTH - filled)}\x1b[22m ${pct}%${left}`,
    );
  }
  return parts.length > 0 ? parts.join(" \x1b[2m·\x1b[22m ") : undefined;
}

export default function usageBar(pi: ExtensionAPI): void {
  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI || ctx.agent.kind !== "main") return;
    const { modelRegistry } = ctx;
    const shown = new Map<string, number>();
    let bars: Bar[] = [];
    let frame = 0;
    let fetching = false;
    // A failed or empty fetch must not wait a full DATA_MS: at session start the credential
    // may not be hydrated yet, and a rejected key or an offline blip looks the same. Retry
    // fast, then back off, so the bar appears on its own instead of on the next user action.
    let retryMs = RETRY_MS;
    let dueAt = 0;
    let failed = true;

    const load = async () => {
      if (fetching) return;
      fetching = true;
      const active = ctx.models.current()?.provider;
      const isOllama = active === "ollama-cloud" || active === "ollama";
      // undefined means "this attempt produced no usable answer" (no key yet, non-OK status,
      // thrown error). Only a real answer replaces the bars, so a token refresh, a 401 while
      // omp rotates credentials, or an offline blip leaves the last good numbers on screen
      // instead of blanking the segment. omp's own usage store keeps last-good reports too.
      let next: Bar[] | undefined;
      try {
        if (isOllama) {
          // ponytail: one ollama.com key per machine; key the balance per account if that changes.
          const model = ctx.models.current();
          const key = model ? await modelRegistry.getApiKey(model) : undefined;
          if (key) {
            const res = await fetch("https://ollama.com/api/balance", {
              headers: { Authorization: `Bearer ${key}` },
              signal: AbortSignal.timeout(10_000),
            });
            if (res.ok) next = ollamaBars(await res.json());
          }
        } else {
          const reports = (await modelRegistry.authStorage.usage.reports({
            baseUrlResolver: (p: string) => modelRegistry.getProviderBaseUrl?.(p),
            signal: AbortSignal.timeout(10_000),
          })) as UsageReport[] | null;
          // Only the quota this session is spending. Another provider's windows are not the
          // user's current limits, and they pushed the active bar off narrow terminals.
          if (reports) next = usedBars(reports).filter(b => b.provider === active);
        }
      } catch {
        // Transient failure: leave `next` undefined so the last good bars stay up.
      }
      if (next !== undefined) bars = next;
      fetching = false;
      // A valid answer with no windows (provider reports no quota) is not a failure worth
      // hammering: back off to the normal poll. No answer at all retries soon.
      failed = next === undefined;
      retryMs = failed ? Math.min(retryMs * 2, RETRY_MAX_MS) : DATA_MS;
      dueAt = Date.now() + retryMs;
    };

    let lastProvider = ctx.models.current()?.provider;
    const tick = () => {
      const now = Date.now();
      const provider = ctx.models.current()?.provider;
      // A /model switch must not leave the previous provider's bars up.
      if (provider !== lastProvider) {
        lastProvider = provider;
        shown.clear();
        bars = [];
        retryMs = RETRY_MS;
        dueAt = 0;
      }
      if (now >= dueAt) {
        // Claim the slot before awaiting: load() is fire-and-forget, so the next tick must not
        // start a second request while this one is in flight.
        dueAt = now + RETRY_MAX_MS;
        void load();
      }
      // Leave room for the model chip on the left and the token/cost facts on the right.
      const budget = Math.max(0, (process.stdout.columns ?? 200) - 90);
      ctx.ui.setStatus("usage-bar", paint(bars, shown, frame++, now, budget));
    };

    // Typing is what the user notices as "it appeared when I typed": retry immediately when
    // the session gets busy, so a recovered credential or network shows up right away.
    const nudge = () => {
      if (failed) dueAt = 0;
    };
    pi.on("agent_start", nudge);
    pi.on("turn_start", nudge);
    pi.on("message_start", nudge);

    ctx.setInterval(tick, ANIM_MS);
    tick();
  });
}
