import type { Position, Report } from "./analyze.ts";
import { CoinGeckoError } from "./coingecko.ts";

/** One line of the analysis stream. Lines arrive in this order; an error ends the stream. */
export type StreamEvent =
  | { type: "total"; count: number }
  | { type: "position"; position: Position }
  | { type: "report"; report: Omit<Report, "positions"> }
  | { type: "error"; error: "busy" | "failed" };

export interface Progress {
  total: (count: number) => void;
  position: (p: Position) => void;
}

/** Runs an analysis and sends each finding as a line of JSON the moment it is ready. */
export function reportStream(run: (on: Progress) => Promise<Report>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let open = true;
  return new ReadableStream({
    async start(controller) {
      const send = (e: StreamEvent) => {
        if (open) controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
      };
      try {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars -- already sent one by one
        const { positions, ...report } = await run({
          total: (count) => send({ type: "total", count }),
          position: (position) => send({ type: "position", position }),
        });
        send({ type: "report", report });
      } catch (e) {
        // The text of an error stays on the server.
        console.error("analysis failed:", e instanceof CoinGeckoError ? `CoinGecko ${e.status}` : e instanceof Error ? e.name : "unknown");
        send({ type: "error", error: e instanceof CoinGeckoError && e.status === 429 ? "busy" : "failed" });
      }
      if (open) controller.close();
    },
    cancel() {
      open = false;
    },
  });
}
