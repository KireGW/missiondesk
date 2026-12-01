import { buildWorkspaceCurrentSignals } from "../src/lib/product/current-signals-feed";
import { institutionalEvidence } from "../src/lib/product/current-signal-context";
export {
  noiseReason,
  coverageQueue,
  institutionalEvidence,
} from "../src/lib/product/current-signal-context";
export function shadowSelect(
  input: Parameters<typeof buildWorkspaceCurrentSignals>[0],
  _mode: string,
) {
  const items = buildWorkspaceCurrentSignals(input);
  return {
    items,
    eligible: items,
    institutional: items.flatMap((item) => {
      const evidence = institutionalEvidence(item, input.policy);
      return evidence ? [{ id: item.id, ...evidence }] : [];
    }),
  };
}
