// Vercel prefixes the system targets for the Next client build. Custom
// environments can also report "preview", so check the explicit target too.
// Preview access control remains with Vercel Deployment Protection.
export function allowsFrontOffice(env: string | undefined, target: string | undefined) {
  if (target !== undefined && target !== env) return false;
  return env === "preview" ||
    (process.env.NODE_ENV === "development" && (env === undefined || env === "development"));
}

export const showFrontOffice = allowsFrontOffice(
  process.env.NEXT_PUBLIC_VERCEL_ENV,
  process.env.NEXT_PUBLIC_VERCEL_TARGET_ENV,
);
