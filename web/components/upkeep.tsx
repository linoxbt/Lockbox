"use client";
// Upkeep anyone can pay for (no authorization): sweep() pays a financed lockbox's free balance to its lender, and
// extend(id) brings an archived invoice back (archived entries are restored when a transaction touches them, D-011).
// The keeper does both for the lockboxes it covers; on mainnet it skips the fleet's unless configured to (D-077), so
// a lender or business there presses Sweep itself.
import { Pill, TxButton } from "./ui.tsx";
import { sc, send } from "@/lib/chain.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer, IndexerError } from "@/lib/indexer.ts";
import { useWallet } from "@/lib/wallet.tsx";

/** Whether the indexer's keeper sweeps and renews `lb`: "on", "off", or null while unknown. */
export function useKeeper(lb: string): "on" | "off" | null {
  const h = usePoll(() => indexer.health(lb).catch((e: unknown) => {
    if (e instanceof IndexerError && e.status === 404) return null; // not followed yet
    throw e;
  }), 60_000, [lb]);
  const k = h.data?.keeper;
  return k === "on" || k === "off" ? k : null;
}

/** Sweep: pays the lockbox's free balance to the lender of its open financing, up to what is owed. */
export function SweepButton({ lb, financed, free, owed, onDone }: { lb: string; financed: boolean; free: bigint; owed: bigint; onDone: () => void }) {
  const { address } = useWallet();
  const keeper = useKeeper(lb);
  return (
    <div className="upkeep">
      <div className="upkeep-h">
        <h3>Sweep</h3>
        {keeper === "off" ? <Pill tone="warn"><span data-testid="keeper-off">Keeper off</span></Pill> : null}
      </div>
      <TxButton
        label="Sweep"
        testId="sweep"
        variant="secondary"
        disabledReason={!address ? "Connect wallet" : !financed ? "No financing" : owed <= 0n ? "Nothing owed" : free <= 0n ? "Nothing to sweep" : null}
        run={() => send(address!, lb, "sweep")}
        onDone={onDone}
      />
    </div>
  );
}

/** Restore: extend(id) on an archived invoice, which restores its entry. */
export function RestoreButton({ lb, id, onDone }: { lb: string; id: bigint; onDone: () => void }) {
  const { address } = useWallet();
  return (
    <TxButton
      label="Restore"
      testId={`restore-${id}`}
      variant="secondary"
      disabledReason={!address ? "Connect wallet" : null}
      run={() => send(address!, lb, "extend", [sc.u64(id)])}
      onDone={onDone}
    />
  );
}
