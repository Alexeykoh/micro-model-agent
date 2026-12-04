// Сбор источников для `mma harness validate` (H18.4): живой bootstrap даёт
// system/тулы/конфиг/health, а файлы скиллов, AGENTS.md и памяти читаются
// здесь — модуль `validate` остаётся чистой функцией без FS/сети.
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { agentsMdPaths, bootstrap } from "../core/bootstrap";
import { DEFINITIONS } from "../config/registry";
import { SkillsLoader, type SkillKind, type SkillMeta } from "../modules/skills";
import type {
  HarnessValidateInput,
  ValidateConfigKeyInput,
  ValidateMemoryInput,
  ValidateSkillInput,
} from "../modules/harness";
import { collectLiveHarnessFrom } from "./harness-live";

const MEMORY_FILES = ["conventions", "decisions", "errors", "facts"] as const;

/** Имя скилла: каталог для `SKILL.md`, иначе имя файла без `.md`. */
function skillDirName(path: string): string {
  const stem = basename(path).replace(/\.md$/i, "");
  const normalized = stem.toLowerCase();
  return normalized === "skill" || normalized === "index" ? basename(dirname(path)) : stem;
}

function skillInput(skill: SkillMeta): ValidateSkillInput {
  return {
    name: skill.name,
    dirName: skillDirName(skill.sourcePath),
    sourcePath: skill.sourcePath,
    description: skill.description,
    keywords: skill.keywords,
    chars: skill.content.length,
    content: skill.content,
    kind: skill.kind,
  };
}

/**
 * Скиллы по источникам, а не только дедуплицированный `getAvailable()`:
 * дубль имени внутри одного источника иначе неотличим от легального override.
 */
function collectSkills(
  boot: Awaited<ReturnType<typeof bootstrap>>,
): ValidateSkillInput[] {
  const sources = boot.skillsModule.getSources();
  if (sources === undefined) {
    return boot.skillsModule.getAvailable().map(skillInput);
  }
  const loader = new SkillsLoader();
  const groups: Array<[string, SkillKind]> = [
    [sources.builtinDir, "builtin"],
    [sources.globalDir, "global"],
    [sources.projectDir, "project"],
  ];
  const items: ValidateSkillInput[] = [];
  for (const [dir, kind] of groups) {
    for (const skill of loader.loadFromDir(dir, kind)) items.push(skillInput(skill));
  }
  return items;
}

function collectAgentsMd(boot: Awaited<ReturnType<typeof bootstrap>>) {
  if (boot.noAgentsMd) return { files: [], disabled: true };
  const files = agentsMdPaths(boot.baseDir, boot.configDir)
    .filter((path) => existsSync(path))
    .map((path) => ({ path, content: readFileSync(path, "utf-8") }));
  return { files };
}

function collectMemory(boot: Awaited<ReturnType<typeof bootstrap>>): ValidateMemoryInput[] {
  return MEMORY_FILES.map((name) => {
    const path = join(boot.configDir, "memory", `${name}.md`);
    try {
      const content = boot.memoryStore.read(name);
      return { name, path, chars: content.length, readable: true, content };
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      return { name, path, chars: 0, readable: false, cause };
    }
  });
}

function collectConfigKeys(boot: Awaited<ReturnType<typeof bootstrap>>): ValidateConfigKeyInput[] {
  return DEFINITIONS.map((def) => {
    let value: unknown;
    try {
      value = def.get(boot.config);
    } catch {
      // Частичный конфиг — ключ считается пустым, а не роняет весь отчёт.
      value = undefined;
    }
    return { key: def.key, value };
  });
}

/** Источники `validate` из уже поднятого bootstrap (один bootstrap на команду). */
export async function collectValidateInputFrom(
  boot: Awaited<ReturnType<typeof bootstrap>>,
): Promise<HarnessValidateInput> {
  const snapshot = await collectLiveHarnessFrom(boot);
  const system = snapshot.system;
  return {
    system: {
      text: system.text,
      tokenCount: system.tokenCount,
      budget: system.budget,
      excluded: system.excluded,
      blocks: system.blocks,
    },
    tools: snapshot.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    })),
    skills: { health: snapshot.skillHealth, items: collectSkills(boot) },
    agentsMd: collectAgentsMd(boot),
    memory: collectMemory(boot),
    config: {
      provider: boot.config.provider.active ?? boot.config.provider.type,
      model: boot.config.model,
      keys: collectConfigKeys(boot),
    },
    baseDir: boot.baseDir,
  };
}

/** `mma harness validate` без поднятого bootstrap. */
export async function collectLiveValidateInput(): Promise<HarnessValidateInput> {
  return collectValidateInputFrom(await bootstrap());
}
