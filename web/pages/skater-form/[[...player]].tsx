import type { GetStaticPaths, GetStaticProps } from "next";
import { NextSeo } from "next-seo";
import { useRouter } from "next/router";
import React from "react";

import SkaterForm from "components/SkaterForm/SkaterForm";
import styles from "components/SkaterForm/SkaterForm.module.scss";
import NameSearchBar from "components/WiGO/NameSearchBar";
import type { SkaterForm as Form } from "lib/skaterForm/skaterForm";

type Props = { form: Form | null };
const HOUR = 3600;

export const getStaticPaths: GetStaticPaths = async () => ({ paths: [], fallback: "blocking" });

/** One answer per skater, kept for an hour: the numbers change once a night. */
export const getStaticProps: GetStaticProps<Props> = async ({ params }) => {
  const parts = params?.player;
  if (!parts || parts.length === 0) return { props: { form: null } };
  if (!Array.isArray(parts) || parts.length !== 1 || !/^[1-9]\d{6}$/.test(parts[0])) return { notFound: true };
  const { readSkaterForm } = await import("lib/skaterForm/skaterForm.server");
  const form = await readSkaterForm(Number(parts[0]));
  return form ? { props: { form }, revalidate: form.status === "unavailable" ? 60 : HOUR } : { notFound: true, revalidate: HOUR };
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
