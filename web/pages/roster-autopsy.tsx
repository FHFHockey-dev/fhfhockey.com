import Head from "next/head";
import dynamic from "next/dynamic";

import ClientOnly from "components/ClientOnly";
import Container from "components/Layout/Container";
import RosterAutopsy from "components/RosterAutopsy/RosterAutopsy";
import styles from "components/RosterAutopsy/RosterAutopsy.module.scss";
import { allowsFrontOffice, showFrontOffice } from "lib/frontOffice/visibility";

const YahooRehearsal = process.env.NODE_ENV === "development" ? dynamic(() => import("components/FrontOffice/YahooRehearsal")) : null;

// Check the server deployment independently of the client build, including
// Next's data requests for client navigation.
export function getServerSideProps() {
  if (!showFrontOffice || !allowsFrontOffice(process.env.VERCEL_ENV, process.env.VERCEL_TARGET_ENV)) {
    return { notFound: true };
  }
  return { props: {} };
}

export default function RosterAutopsyPage() {
  // Keep manual storage and its autosave effects entirely outside a fixture session.
  const replay = YahooRehearsal && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tradeDesk") === "yahoo";
  return <>
    <Head><title>Fantasy Front Office | FHFH</title><meta name="description" content="Assess your roster, scout the waiver wire, test trade partners and plan your fantasy hockey playoffs." /></Head>
    <Container><ClientOnly>{replay ? <div className={styles.page}><YahooRehearsal /></div> : <RosterAutopsy />}</ClientOnly></Container>
  </>;
}
