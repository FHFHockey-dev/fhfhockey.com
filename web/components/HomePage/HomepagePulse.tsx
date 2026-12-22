import { curveMonotoneX, line } from "d3";
import { useEffect, useState } from "react";
import useSWR from "swr";

import type { HomepageAccuracyPoint, HomepagePulsePoint } from "lib/homepagePulse";
import styles from "styles/Home.module.scss";

type HomepagePulseProps = {
  initialPoints?: HomepagePulsePoint[];
  initialVisitorPoints?: HomepagePulsePoint[];
  accuracyPoints?: HomepageAccuracyPoint[];
};

type HomepagePulseResponse = {
  points: HomepagePulsePoint[];
};

async function fetchPulse(url: string): Promise<HomepagePulseResponse> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Unable to refresh homepage pulse");
  return response.json();
}

const SERIES_HOLD_MS = 8_000;
const SERIES_FADE_MS = 600;

function toSmoothPath(points: HomepagePulsePoint[]): string {
  const valuesByTime = new Map<number, number>();
  for (const point of points) {
    const time = Date.parse(point.timestamp);
    if (Number.isFinite(time) && Number.isFinite(point.value)) {
      valuesByTime.set(time, point.value);
    }
  }
  if (valuesByTime.size < 2) return "";

  const samples = Array.from(valuesByTime).sort(([a], [b]) => a - b);
  const firstTimestamp = samples[0][0];
  const timestampRange = samples[samples.length - 1][0] - firstTimestamp;
  const values = samples.map(([, value]) => value);
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  const observedRange = maximum - minimum;
  const visualRange = Math.max(observedRange, 0.025);
  const domainMinimum = Math.max(0, minimum - visualRange * 0.2);
  const domainMaximum = maximum + visualRange * 0.2;
  const domainRange = Math.max(domainMaximum - domainMinimum, 0.001);

  return line<[number, number]>()
    .x(([time]) => ((time - firstTimestamp) / timestampRange) * 100)
    .y(([, value]) => {
      const y = 25 - ((value - domainMinimum) / domainRange) * 22;
      return Math.max(2, Math.min(26, y));
    })
    .curve(curveMonotoneX)(samples) ?? "";
}

export default function HomepagePulse({
  initialPoints = [],
  initialVisitorPoints = [],
  accuracyPoints = [],
}: HomepagePulseProps) {
  const { data } = useSWR<HomepagePulseResponse>(
    "/api/v1/homepage/pulse",
    fetchPulse,
    {
      fallbackData: { points: initialPoints },
      refreshInterval: 5 * 60 * 1000,
      revalidateOnFocus: false,
      revalidateOnMount: false,
    },
  );
  const { data: visitorData } = useSWR<HomepagePulseResponse>(
    "/api/v1/homepage/visitors",
    fetchPulse,
    {
      fallbackData: { points: initialVisitorPoints },
      refreshInterval: 6 * 60 * 60 * 1000,
      revalidateOnFocus: false,
      revalidateOnMount: initialVisitorPoints.length === 0,
    },
  );
  const modelPath = toSmoothPath(data?.points ?? initialPoints);
  const visitorPath = toSmoothPath(
    visitorData?.points ?? initialVisitorPoints,
  );
  const paths = [toSmoothPath(accuracyPoints), modelPath, visitorPath].filter(Boolean);
  if (!modelPath && !visitorPath) {
    const counts = accuracyPoints.flatMap(({ timestamp, playerCount }) =>
      playerCount == null ? [] : [{ timestamp, value: playerCount }],
    );
    const countPath = toSmoothPath(counts);
    if (countPath) paths.push(countPath);
  }
  const seriesCount = paths.length;
  const [activeSeries, setActiveSeries] = useState(0);
  const [isFading, setIsFading] = useState(false);

  useEffect(() => {
    setIsFading(false);
    if (seriesCount < 2) return;

    let fadeTimer: ReturnType<typeof setTimeout> | undefined;
    const seriesTimer = setInterval(() => {
      setIsFading(true);
      fadeTimer = setTimeout(() => {
        setActiveSeries((current) => (current + 1) % seriesCount);
        setIsFading(false);
      }, SERIES_FADE_MS);
    }, SERIES_HOLD_MS);

    return () => {
      clearInterval(seriesTimer);
      if (fadeTimer) clearTimeout(fadeTimer);
    };
  }, [seriesCount]);

  const path = paths[activeSeries] ?? paths[0];
  if (!path) return null;

  return (
    <svg
      className={styles.homepagePulse}
      viewBox="0 0 100 28"
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
      data-accuracy-population={accuracyPoints[0]?.population}
    >
      <defs>
        <linearGradient id="homepage-pulse-gradient" x1="0" x2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0" />
          <stop offset="0.16" stopColor="currentColor" stopOpacity="0.82" />
          <stop offset="0.72" stopColor="currentColor" stopOpacity="1" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0.08" />
        </linearGradient>
      </defs>
      <g
        className={`${styles.homepagePulseSeries} ${
          isFading ? styles.homepagePulseSeriesFading : ""
        }`}
      >
        <path
          className={styles.homepagePulseGhostLine}
          d={path}
          vectorEffect="non-scaling-stroke"
        />
        <path
          className={styles.homepagePulseGlowLine}
          d={path}
          vectorEffect="non-scaling-stroke"
        />
        <path
          className={styles.homepagePulseLine}
          d={path}
          vectorEffect="non-scaling-stroke"
        />
      </g>
    </svg>
  );
}
