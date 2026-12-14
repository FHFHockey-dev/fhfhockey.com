import Head from "next/head";
import dynamic from "next/dynamic";

import ClientOnly from "components/ClientOnly";
import Container from "components/Layout/Container";
import RosterAutopsy from "components/RosterAutopsy/RosterAutopsy";
import styles from "components/RosterAutopsy/RosterAutopsy.module.scss";

const YahooRehearsal = process.env.NODE_ENV === "development" ? dynamic(() => import("components/FrontOffice/YahooRehearsal")) : null;

export default function RosterAutopsyPage() {
  // Keep manual storage and its autosave effects entirely outside a fixture session.
  const replay = YahooRehearsal && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tradeDesk") === "yahoo";
  return <>
    <Head><title>Fantasy Front Office | FHFH</title><meta name="description" content="Assess your roster, scout the waiver wire, test trade partners and plan your fantasy hockey playoffs." /></Head>
    <Container><ClientOnly>{replay ? <div className={styles.page}><YahooRehearsal /></div> : <RosterAutopsy />}</ClientOnly></Container>
  </>;
}
