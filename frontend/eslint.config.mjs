import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettierConfig from "eslint-config-prettier";

const FEATURES = ["auth", "chat", "profile", "tickets", "inspector", "official"];

const featureBoundaryConfigs = FEATURES.map((featureName) => {
  const otherFeatureDeepPatterns = FEATURES.filter((other) => other !== featureName).flatMap(
    (other) => [
      {
        group: [`@/features/${other}/*`, `../${other}/*`, `../../features/${other}/*`],
        message: `Import from '@/features/${other}' public index.ts instead of deep internals.`,
      },
    ],
  );

  return {
    files: [`src/features/${featureName}/**/*.{ts,tsx}`],
    ignores: ["**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/app/*", "@/server/*", "msw", "msw/*"],
              message: `Feature '${featureName}' cannot import from app/, server/, or msw.`,
            },
            ...otherFeatureDeepPatterns,
          ],
        },
      ],
    },
  };
});

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  prettierConfig,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "jsx-a11y/alt-text": "error",
      "jsx-a11y/anchor-is-valid": "error",
      "jsx-a11y/aria-props": "error",
      "jsx-a11y/aria-proptypes": "error",
      "jsx-a11y/aria-role": "error",
      "jsx-a11y/aria-unsupported-elements": "error",
      "jsx-a11y/click-events-have-key-events": "error",
      "jsx-a11y/heading-has-content": "error",
      "jsx-a11y/html-has-lang": "error",
      "jsx-a11y/interactive-supports-focus": "error",
      "jsx-a11y/label-has-associated-control": "error",
      "jsx-a11y/no-noninteractive-element-interactions": "warn",
      "jsx-a11y/no-redundant-roles": "error",
      "jsx-a11y/role-has-required-aria-props": "error",
      "jsx-a11y/role-supports-aria-props": "error",
    },
  },
  // Core layer: strictly framework-agnostic TypeScript
  {
    files: ["src/core/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "react", message: "core/ must remain framework-agnostic (no React)." },
            { name: "react-dom", message: "core/ must remain framework-agnostic (no React)." },
            { name: "next", message: "core/ must remain framework-agnostic (no Next.js)." },
          ],
          patterns: [
            {
              group: [
                "next/*",
                "@/shared/*",
                "@/features/*",
                "@/app/*",
                "@/server/*",
                "msw",
                "msw/*",
              ],
              message: "core/ cannot depend on next/*, shared/, features/, app/, server/, or msw.",
            },
          ],
        },
      ],
    },
  },
  // Shared layer: UI primitives, hooks, i18n, utils — no features, app, or server
  {
    files: ["src/shared/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/features/*", "@/app/*", "@/server/*", "msw", "msw/*"],
              message: "shared/ cannot import from features/, app/, server/, or msw.",
            },
          ],
        },
      ],
    },
  },
  // Feature boundaries: only public index.ts across features
  ...featureBoundaryConfigs,
  // App UI routes: cannot import server internals directly (only /api/* and instrumentation may)
  {
    files: ["src/app/**/*.{ts,tsx}"],
    ignores: ["src/app/api/**/*", "**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/server/*", "msw", "msw/*"],
              message: "App UI routes must call BFF /api/* routes rather than importing server/.",
            },
          ],
        },
      ],
    },
  },
  // Server layer: no React, features, app, or msw
  {
    files: ["src/server/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "react", message: "server/ cannot import React." },
            { name: "react-dom", message: "server/ cannot import React DOM." },
          ],
          patterns: [
            {
              group: ["@/features/*", "@/app/*", "msw", "msw/*"],
              message: "server/ cannot import features/, app/, or msw.",
            },
          ],
        },
      ],
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "coverage/**"]),
]);

export default eslintConfig;
