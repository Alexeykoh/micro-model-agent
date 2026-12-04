// Проверки источников скиллов (H18.4): имя/каталог, метаданные, дубли,
// бюджет загрузки и ссылки на отсутствующие файлы.
import { estimateTokens } from "../../llm/token-counter";
import { SKILLS_LOADED_TOKENS_CAP } from "../skills/load-budget";
import {
  check,
  issue,
  unavailable,
  type HarnessCheck,
  type HarnessIssue,
  type HarnessValidateInput,
} from "./validate-types";
import { linkIssues } from "./validate-scan";

type Skill = NonNullable<HarnessValidateInput["skills"]>["items"][number];

/** Имя, которое скилл обязан носить: каталог (`SKILL.md`) или файл без `.md`. */
function expectedName(skill: Skill): string {
  if (skill.dirName !== undefined) return skill.dirName;
  const file = skill.sourcePath.replace(/\\/g, "/").split("/").pop() ?? skill.sourcePath;
  return file.replace(/\.md$/i, "").replace(/\.skill$/i, "");
}

/** Имя не совпадает с каталогом/файлом: качество, а не поломка загрузки. */
function nameMismatchIssues(skills: readonly Skill[]): HarnessIssue[] {
  const issues: HarnessIssue[] = [];
  for (const skill of skills) {
    const expected = expectedName(skill);
    if (skill.name === expected) continue;
    issues.push(
      issue(
        skill.sourcePath,
        1,
        `skill name "${skill.name}" does not match "${expected}"`,
        "rename the frontmatter name or the skill directory/file",
        "cli.harness.validate.fix_skill_name",
        "cli.harness.validate.fix_rename_skill",
        { name: skill.name, expected },
      ),
    );
  }
  return issues;
}

/** Дубли имён: внутри источника — ошибка, между источниками — легальный override. */
function duplicateIssues(skills: readonly Skill[]): { issues: HarnessIssue[]; fatal: boolean } {
  const issues: HarnessIssue[] = [];
  let fatal = false;
  const groups = new Map<string, Skill[]>();
  for (const skill of skills) {
    const list = groups.get(skill.name) ?? [];
    list.push(skill);
    groups.set(skill.name, list);
  }
  for (const [name, list] of groups) {
    if (list.length < 2) continue;
    const sameKind = new Set(list.map((skill) => skill.kind ?? "")).size === 1;
    if (sameKind) fatal = true;
    for (const skill of list.slice(1)) {
      issues.push(
        issue(
          skill.sourcePath,
          1,
          sameKind ? `duplicate skill name: ${name}` : `skill overrides another source: ${name}`,
          sameKind ? "rename one of the skills" : "keep the override or rename the skill",
          sameKind ? "cli.harness.validate.fix_duplicate_skill" : "cli.harness.validate.fix_skill_override",
          "cli.harness.validate.fix_rename_skill",
          { name },
        ),
      );
    }
  }
  return { issues, fatal };
}

function metadataIssues(skills: readonly Skill[]): HarnessIssue[] {
  const issues: HarnessIssue[] = [];
  for (const skill of skills) {
    if (skill.description.trim() !== "") continue;
    issues.push(
      issue(
        skill.sourcePath,
        1,
        `${skill.name}: description missing`,
        "add a non-empty description to the frontmatter",
        "cli.harness.validate.fix_skill_description",
        "cli.harness.validate.fix_skill_frontmatter",
        { name: skill.name },
      ),
    );
  }
  return issues;
}

function keywordIssues(skills: readonly Skill[]): HarnessIssue[] {
  const issues: HarnessIssue[] = [];
  for (const skill of skills) {
    if (skill.keywords.some((keyword) => keyword.trim() !== "")) continue;
    issues.push(
      issue(
        skill.sourcePath,
        1,
        `${skill.name}: keywords missing`,
        "add search keywords to the frontmatter",
        "cli.harness.validate.fix_skill_keywords",
        "cli.harness.validate.fix_skill_frontmatter",
        { name: skill.name },
      ),
    );
  }
  return issues;
}

function skillBudget(input: HarnessValidateInput): HarnessCheck {
  const skills = input.skills?.items ?? [];
  const budget = input.skills?.budgetTokens ?? SKILLS_LOADED_TOKENS_CAP;
  const issues: HarnessIssue[] = [];
  let unknown = 0;
  for (const skill of skills) {
    const tokens = skill.tokens ?? (skill.content !== undefined ? estimateTokens(skill.content) : undefined);
    if (tokens === undefined) {
      unknown++;
      continue;
    }
    if (tokens <= budget) continue;
    issues.push(
      issue(
        skill.sourcePath,
        1,
        `${skill.name}: ${tokens} tokens exceeds budget ${budget}`,
        "shorten the skill body or split it",
        "cli.harness.validate.fix_skill_budget",
        "cli.harness.validate.fix_shrink_skill",
        { name: skill.name, tokens, budget },
      ),
    );
  }
  const result = check(
    "skills.budget",
    "warn",
    issues,
    `${skills.length} skills within budget ${budget}`,
    "cli.harness.validate.detail_skill_budget",
    { count: skills.length, budget },
  );
  return result.status === "pass" && unknown > 0
    ? { ...result, status: "warn", detail: `size unavailable for ${unknown} skills`, detailKey: "cli.harness.validate.detail_skill_size_unknown", params: { count: unknown } }
    : result;
}

/** Все проверки секции skills, включая loader health и ссылки. */
function skillChecks(input: HarnessValidateInput, exists: (path: string) => boolean): HarnessCheck[] {
  const skills = input.skills;
  if (skills === undefined) {
    return [
      unavailable("skills.loader", "error", "skills unavailable", "cli.harness.validate.detail_skills_unavailable"),
      unavailable("skills.names", "error", "skills unavailable", "cli.harness.validate.detail_skills_unavailable"),
      unavailable("skills.name_mismatch", "warn", "skills unavailable", "cli.harness.validate.detail_skills_unavailable"),
      unavailable("skills.metadata", "error", "skills unavailable", "cli.harness.validate.detail_skills_unavailable"),
      unavailable("skills.keywords", "warn", "skills unavailable", "cli.harness.validate.detail_skills_unavailable"),
      unavailable("skills.budget", "warn", "skills unavailable", "cli.harness.validate.detail_skills_unavailable"),
      unavailable("skills.links", "error", "skills unavailable", "cli.harness.validate.detail_skills_unavailable"),
    ];
  }
  const health = skills.health;
  const loader =
    health === undefined
      ? unavailable("skills.loader", "error", "loader health unavailable", "cli.harness.validate.detail_skill_health_unavailable")
      : check(
          "skills.loader",
          "error",
          health.status === "failed"
            ? [
                issue(
                  "skills",
                  undefined,
                  `skills loader failed: ${health.reason ?? "unknown"}`,
                  "check the skills directories and manifest signatures",
                  "cli.harness.validate.fix_skill_loader",
                  "cli.harness.validate.fix_check_skills_dir",
                  { reason: health.reason ?? "unknown" },
                ),
              ]
            : health.status === "degraded"
              ? [
                  issue(
                    "skills",
                    undefined,
                    `skills loader degraded: ${health.reason ?? "unknown"}`,
                    "reload the skills and fix the rescan error",
                    "cli.harness.validate.fix_skill_degraded",
                    "cli.harness.validate.fix_check_skills_dir",
                    { reason: health.reason ?? "unknown" },
                  ),
                ]
              : [],
          `${skills.items.length} available, loader ${health.status}`,
          "cli.harness.validate.detail_skill_health",
          { count: skills.items.length, status: health.status },
        );

  const names = duplicateIssues(skills.items);
  const namesCheck = check(
    "skills.names",
    names.fatal ? "error" : "warn",
    names.issues,
    `${skills.items.length} names checked`,
    "cli.harness.validate.detail_skill_names",
    { count: skills.items.length },
  );
  const mismatch = check(
    "skills.name_mismatch",
    "warn",
    nameMismatchIssues(skills.items),
    `${skills.items.length} names checked`,
    "cli.harness.validate.detail_skill_names",
    { count: skills.items.length },
  );
  const metadata = check(
    "skills.metadata",
    "error",
    metadataIssues(skills.items),
    `${skills.items.length} descriptions checked`,
    "cli.harness.validate.detail_skill_metadata",
    { count: skills.items.length },
  );
  const keywords = check(
    "skills.keywords",
    "warn",
    keywordIssues(skills.items),
    `${skills.items.length} keyword lists checked`,
    "cli.harness.validate.detail_skill_keywords",
    { count: skills.items.length },
  );

  let linkData = 0;
  const linkProblems: HarnessIssue[] = [];
  for (const skill of skills.items) {
    if (skill.content === undefined) continue;
    linkData++;
    const baseDir = input.baseDir;
    linkProblems.push(...linkIssues(skill.sourcePath, skill.content, baseDir, exists));
  }
  const links =
    linkData === 0
      ? unavailable("skills.links", "error", "skill bodies unavailable", "cli.harness.validate.detail_skill_bodies_unavailable")
      : check(
          "skills.links",
          "error",
          linkProblems,
          `${linkData} skill bodies scanned`,
          "cli.harness.validate.detail_skill_links",
          { count: linkData },
        );

  return [loader, namesCheck, mismatch, metadata, keywords, skillBudget(input), links];
}

export { skillChecks };
