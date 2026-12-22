import Link from "next/link";
import { NextSeo } from "next-seo";
import Container from "components/Layout/Container";
import styles from "styles/InfoPage.module.scss";

/** Shown for any server error. Keep it free of data requests so it works when they fail. */
export default function ErrorPage() {
  return (
    <Container>
      <NextSeo
        title="Temporarily unavailable | Five Hole Fantasy Hockey"
        description="This page is temporarily unavailable on Five Hole Fantasy Hockey."
        noindex
      />
      <article className={styles.page}>
        <header>
          <p className={styles.eyebrow}>500 · Play stopped</p>
          <h1>This page is temporarily unavailable</h1>
          <p>Something went wrong on our side. Please try again in a few minutes.</p>
        </header>
        <div className={styles.actions}>
          <Link className={styles.action} href="/">Go to home</Link>
          <button className={styles.action} type="button" onClick={() => window.location.reload()}>
            Try again
          </button>
        </div>
      </article>
    </Container>
  );
}

// Keeps this page out of the static build (don't add pages/500). With rewrites in next.config.js,
// Next swaps a static error page for the page that failed, which then crashes without its data.
ErrorPage.getInitialProps = async () => ({});
