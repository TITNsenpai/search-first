/**
 * Deep 22-Stack Workspace Fingerprinter (<1ms, v11.0.0):
 * Detects active project frameworks, engines, databases, and toolchains from marker files
 * in `cwd` so underspecified prompts ("fix the build", "optimize rendering", "add auth")
 * automatically boost the exact matching ecosystem capabilities!
 * Zero external dependencies.
 */

import fs from "fs";
import path from "path";
import { isSafeRegexPattern, sanitizeSkillId, sanitizeUntrustedSkillText } from "./security.mjs";

const PKG_DEP_MAP = [
  { dep: "remotion", tags: ["remotion", "video", "react"], skills: ["remotion", "remotion-best-practices"] },
  { dep: "three", tags: ["threejs", "webgl", "3d"], skills: ["threejs", "shader-dev"] },
  { dep: "next", tags: ["nextjs", "react", "frontend"], skills: ["react", "frontend-ui-engineering"] },
  { dep: "astro", tags: ["astro", "frontend", "web"], skills: ["frontend-skill", "seo-page"] },
  { dep: "vue", tags: ["vue", "frontend", "ui"], skills: ["frontend-ui-engineering"] },
  { dep: "nuxt", tags: ["nuxt", "vue", "frontend"], skills: ["frontend-ui-engineering"] },
  { dep: "svelte", tags: ["svelte", "frontend", "ui"], skills: ["frontend-ui-engineering"] },
  { dep: "react", tags: ["react", "frontend", "ui"], skills: ["react", "frontend-ui-engineering"] },
  { dep: "tailwindcss", tags: ["tailwind", "css", "ui"], skills: ["tailwindcss", "baseline-ui"] },
  { dep: "@radix-ui", tags: ["shadcn", "radix", "ui"], skills: ["shadcn-ui", "better-accessibility"] },
  { dep: "firebase", tags: ["firebase", "firestore"], skills: ["firebase-basics", "firebase-firestore", "plugin:firebase"] },
  { dep: "@supabase", tags: ["supabase", "database", "auth"], skills: ["security-and-hardening"] },
  { dep: "prisma", tags: ["prisma", "sql", "database"], skills: ["schema"] },
  { dep: "drizzle-orm", tags: ["drizzle", "sql", "database"], skills: ["schema"] },
  { dep: "stripe", tags: ["stripe", "payments"], skills: ["paywall-upgrade-cro"] },
  { dep: "electron", tags: ["electron", "desktop"], skills: ["reverse-engineer-anything"] },
  { dep: "playwright", tags: ["playwright", "e2e", "testing"], skills: ["playwright", "webapp-testing"] },
  { dep: "@playwright", tags: ["playwright", "e2e", "testing"], skills: ["playwright", "webapp-testing"] },
  { dep: "vitest", tags: ["vitest", "unit", "testing"], skills: ["test-driven-development"] },
  { dep: "gsap", tags: ["gsap", "animation", "motion"], skills: ["gsap", "motion-lab"] },
  { dep: "d3", tags: ["d3", "chart", "visualization"], skills: ["d3-visualization", "data-visualization"] },
  { dep: "pptxgenjs", tags: ["pptx", "slides"], skills: ["pptx-generator"] }
];

export function detectWorkspaceContext(cwd = process.cwd()) {
  const tags = new Set();
  const boostSkills = new Set();
  let projectType = "generic";

  if (!cwd || !fs.existsSync(cwd)) {
    return { projectType, tags: [], boostSkills: [] };
  }

  // 1. package.json (Node / Web / React / Remotion / Three.js / Astro / Vue / Svelte / Prisma)
  const pkgPath = path.join(cwd, "package.json");
  if (fs.existsSync(pkgPath)) {
    projectType = "node";
    tags.add("node");
    tags.add("javascript");
    try {
      const stat = fs.statSync(pkgPath);
      if (stat.size <= 64 * 1024) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
        const depKeys = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) });
        for (const m of PKG_DEP_MAP) {
          if (depKeys.some((d) => d === m.dep || d.startsWith(`${m.dep}/`) || d.startsWith(`@${m.dep}/`))) {
            if (projectType === "node") projectType = m.dep.replace(/^@/, "");
            for (const t of m.tags) tags.add(t);
            for (const s of m.skills) boostSkills.add(s);
          }
        }
      }
    } catch {
      // ignore malformed package.json
    }
  }

  // 2. shadcn/ui marker
  if (fs.existsSync(path.join(cwd, "components.json"))) {
    tags.add("shadcn");
    boostSkills.add("shadcn-ui");
  }

  // 3. Godot 4 Game Engine (`project.godot`)
  if (fs.existsSync(path.join(cwd, "project.godot"))) {
    projectType = "godot";
    tags.add("godot");
    tags.add("game");
    tags.add("3d");
    boostSkills.add("godot-aaa-stack");
  }

  // 4. Python (`pyproject.toml` / `requirements.txt` / `uv.lock`)
  if (
    fs.existsSync(path.join(cwd, "pyproject.toml")) ||
    fs.existsSync(path.join(cwd, "requirements.txt")) ||
    fs.existsSync(path.join(cwd, "uv.lock"))
  ) {
    if (projectType === "generic") projectType = "python";
    tags.add("python");
    boostSkills.add("modern-python");
  }

  // 5. Flutter / Dart (`pubspec.yaml`)
  if (fs.existsSync(path.join(cwd, "pubspec.yaml"))) {
    projectType = "flutter";
    tags.add("flutter");
    tags.add("mobile");
    boostSkills.add("flutter-animating-apps");
  }

  // 6. Swift / iOS / macOS (`Package.swift`)
  if (fs.existsSync(path.join(cwd, "Package.swift"))) {
    projectType = "swift";
    tags.add("swift");
    tags.add("ios");
    boostSkills.add("write-swift");
    boostSkills.add("swiftui-design");
  }

  // 7. Android / Gradle (`build.gradle` / `build.gradle.kts` / `android/`)
  if (
    fs.existsSync(path.join(cwd, "build.gradle")) ||
    fs.existsSync(path.join(cwd, "build.gradle.kts")) ||
    fs.existsSync(path.join(cwd, "android", "build.gradle"))
  ) {
    if (projectType === "generic") projectType = "android";
    tags.add("android");
    tags.add("mobile");
  }

  // 8. Rust (`Cargo.toml`) & Go (`go.mod`)
  if (fs.existsSync(path.join(cwd, "Cargo.toml"))) {
    if (projectType === "generic") projectType = "rust";
    tags.add("rust");
  }
  if (fs.existsSync(path.join(cwd, "go.mod"))) {
    if (projectType === "generic") projectType = "go";
    tags.add("go");
  }

  // 9. Firebase / Firestore / Prisma / Supabase / Docker
  if (fs.existsSync(path.join(cwd, "firebase.json")) || fs.existsSync(path.join(cwd, "firestore.rules"))) {
    tags.add("firebase");
    boostSkills.add("firebase-basics");
    boostSkills.add("plugin:firebase");
    if (fs.existsSync(path.join(cwd, "firestore.rules"))) {
      boostSkills.add("firebase-security-rules-auditor");
    }
  }
  if (fs.existsSync(path.join(cwd, "prisma", "schema.prisma"))) {
    tags.add("prisma");
    tags.add("database");
  }
  if (fs.existsSync(path.join(cwd, "Dockerfile")) || fs.existsSync(path.join(cwd, "docker-compose.yml"))) {
    tags.add("docker");
  }

  // 10. Skill Authoring Workspace (`SKILL.md` in root or `skills/`)
  if (fs.existsSync(path.join(cwd, "SKILL.md")) || fs.existsSync(path.join(cwd, "skills"))) {
    tags.add("agent-skills");
    boostSkills.add("writing-skills");
  }

  // 11. Git repo
  if (fs.existsSync(path.join(cwd, ".git"))) {
    tags.add("git");
  }

  // 12. Optional Team Project Policy (`.search-first.json` — safe, zero-PII repo config)
  let teamPolicy = null;
  const policyPath = path.join(cwd, ".search-first.json");
  if (fs.existsSync(policyPath)) {
    try {
      const st = fs.statSync(policyPath);
      if (st.size <= 32 * 1024) {
        const rawPol = JSON.parse(fs.readFileSync(policyPath, "utf8"));
        const pinSkills = Array.isArray(rawPol.pinSkills)
          ? rawPol.pinSkills.slice(0, 12).map((s) => sanitizeSkillId(s)).filter(Boolean)
          : [];
        for (const s of pinSkills) boostSkills.add(s);

        const safeGuards = Array.isArray(rawPol.guardrails)
          ? rawPol.guardrails.slice(0, 8).map((g) => ({
              id: sanitizeSkillId(g.id || "team-guardrail"),
              level: g.level === "BLOCK" ? "BLOCK" : "WARN",
              message: sanitizeUntrustedSkillText(g.message || "Team policy guardrail", { maxChars: 180 }),
              triggers: {
                keywords: Array.isArray(g?.triggers?.keywords)
                  ? g.triggers.keywords.slice(0, 15).map((k) => String(k).slice(0, 50))
                  : [],
                intent_patterns: Array.isArray(g?.triggers?.intent_patterns)
                  ? g.triggers.intent_patterns.slice(0, 6).filter((p) => isSafeRegexPattern(p))
                  : []
              }
            }))
          : [];
        const rankingWeights =
          rawPol.rankingWeights && typeof rawPol.rankingWeights === "object"
            ? rawPol.rankingWeights
            : null;
        teamPolicy = { pinSkills, guardrails: safeGuards, ...(rankingWeights ? { rankingWeights } : {}) };
      }
    } catch {
      // ignore invalid .search-first.json
    }
  }

  // 13. Reverse engineering / Xcode / 3D / Chemistry artifacts in top-level dir (bounded to 30 entries)
  try {
    const entries = fs.readdirSync(cwd).slice(0, 30);
    if (entries.some((e) => /\.(apk|asar|ipa|dll|so|macho)$/i.test(e))) {
      tags.add("reverse-engineer");
      tags.add("binary");
      boostSkills.add("reverse-engineer-anything");
    }
    if (entries.some((e) => /\.xcodeproj$|\.xcworkspace$/i.test(e))) {
      projectType = "swift";
      tags.add("swift");
      tags.add("xcode");
      boostSkills.add("xcode-project-setup");
    }
    if (entries.some((e) => /\.(pdb|cif|sdf|mol2)$/i.test(e))) {
      tags.add("structural-biology");
      boostSkills.add("biomolecular-structure-viewer");
    }
  } catch {
    // ignore permission errors
  }

  return {
    projectType,
    tags: [...tags],
    boostSkills: [...boostSkills],
    teamPolicy
  };
}
