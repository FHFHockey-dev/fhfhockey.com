import Head from "next/head";
import { useRouter } from "next/router";

import ClientOnly from "components/ClientOnly";
import Container from "components/Layout/Container";
import TradeAnalyzer, { FrontOfficeTradeReceiver } from "components/TradeAnalyzer/TradeAnalyzer";

export default function TradeAnalyzerPage() {
  const router = useRouter();
  return <>
    <Head><title>Trade Analyzer | FHFH</title><meta name="description" content="Review an entered fantasy hockey offer, both rosters and explicit drop consequences." /></Head>
    <Container><ClientOnly>{router.isReady && (router.query.from === "front-office" ? <FrontOfficeTradeReceiver /> : <TradeAnalyzer />)}</ClientOnly></Container>
  </>;
}
