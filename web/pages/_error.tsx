import type { NextPageContext } from "next";
import Link from "next/link";
import { NextSeo } from "next-seo";
import Container from "components/Layout/Container";
import styles from "styles/InfoPage.module.scss";

/** Shown for any server error or browser crash. Keep it free of data requests so it works when they fail. */
export default function ErrorPage({ statusCode }: { statusCode?: number }) {
  // Below 500 the request itself was wrong, such as a malformed address, so trying again can't help.
  const badRequest = statusCode !== undefined && statusCode >= 400 && statusCode < 500;
  const label = badRequest ? "Offside" : "Play stopped";
  return (
    <Container>
      <NextSeo
        title={`${badRequest ? "Address not valid" : "Temporarily unavailable"} | Five Hole Fantasy Hockey`}
        description={badRequest
          ? "This address doesn't work on Five Hole Fantasy Hockey."
          : "This page is temporarily unavailable on Five Hole Fantasy Hockey."}
        noindex
      />
      <article className={styles.page}>
        <header>
          <p className={styles.eyebrow}>{statusCode ? `${statusCode} · ${label}` : label}</p>
          <h1>{badRequest ? "This address doesn't work" : "This page is temporarily unavailable"}</h1>
          <p>{badRequest
            ? "It may be mistyped or cut off. Check it, or start again from the home page."
            : "Something went wrong on our side. Please try again in a few minutes."}</p>
        </header>
        <div className={styles.actions}>
          <Link className={styles.action} href="/">Go to home</Link>
          {!badRequest && (
            <button className={styles.action} type="button" onClick={() => window.location.reload()}>
              Try again
            </button>
          )}
        </div>
      </article>
    </Container>
  );
}

// Keeps this page out of the static build (don't add pages/500). With rewrites in next.config.js,
// Next swaps a static error page for the page that failed, which then crashes without its data.
ErrorPage.getInitialProps = async ({ res, err }: NextPageContext) => {
  const statusCode = res?.statusCode ?? err?.statusCode;
  return statusCode ? { statusCode } : {};
};
