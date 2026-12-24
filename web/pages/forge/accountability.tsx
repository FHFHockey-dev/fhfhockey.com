import Head from "next/head";
import ForgeAccountability from "components/ForgeAccountability/ForgeAccountability";

/** Public and standalone, not linked from the navigation. */
export default function ForgeAccountabilityPage() {
  return <><Head><title>FORGE Accountability | FHFH</title>
    <meta key="description" name="description" content="How close FORGE's game-day fantasy hockey projections came to real results." /></Head><ForgeAccountability /></>;
}
