import type { GetServerSideProps } from "next";
import { NextSeo } from "next-seo";
import { useRouter } from "next/router";
import React from "react";

import SkaterForm from "components/SkaterForm/SkaterForm";
import styles from "components/SkaterForm/SkaterForm.module.scss";
import NameSearchBar from "components/WiGO/NameSearchBar";
import type { SkaterForm as Form } from "lib/skaterForm/skaterForm";

type Props = { form: Form | null };

/** The network keeps an answer for an hour and then asks again. A static page would first show the old answer, however old, and "last five games" would be wrong. */
export const getServerSideProps: GetServerSideProps<Props> = async ({ params, res }) => {
  const keep = (seconds: number) => res.setHeader("Cache-Control", `public, s-maxage=${seconds}`), parts = params?.player;
  keep(3600);
  if (!parts || parts.length === 0) return { props: { form: null } };
  if (!Array.isArray(parts) || parts.length !== 1 || !/^[1-9]\d{6}$/.test(parts[0])) return { notFound: true };
  const { readSkaterForm } = await import("lib/skaterForm/skaterForm.server");
  const form = await readSkaterForm(Number(parts[0]));
  if (form?.status === "unavailable") keep(60);
  return form ? { props: { form } } : { notFound: true };
};

export default function SkaterFormPage({ form }: Props) {
  const router = useRouter(), name = form?.player?.name;
  return <main className={styles.page}>
    <NextSeo title={name ? `${name}: Skater Form | FHFHockey` : "Skater Form | FHFHockey"}
      description={`${form?.status === "available" ? name : "Any NHL skater"}: the last five games played beside the average of this season's earlier games.`} />
    <header><h1 className={styles.title}>Skater <span>Form</span></h1><p className={styles.lead}>A skater&rsquo;s last five games beside the rest of their season.</p></header>
    <div className={styles.search}><NameSearchBar onSelect={player => void router.push(`/skater-form/${player.id}`)} /></div>
    {form && <SkaterForm form={form} />}
  </main>;
}
