import Head from "next/head";

import ClientOnly from "components/ClientOnly";
import Container from "components/Layout/Container";
import RosterAutopsy from "components/RosterAutopsy/RosterAutopsy";

export default function RosterAutopsyPage() {
  return <>
    <Head><title>Fantasy Front Office | FHFH</title><meta name="description" content="Assess your roster, scout the waiver wire, test trade partners and plan your fantasy hockey playoffs." /></Head>
    <Container><ClientOnly><RosterAutopsy /></ClientOnly></Container>
  </>;
}
