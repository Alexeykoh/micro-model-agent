# Живые спеки

Здесь остаются спеки, которые описывают **действующий контракт**, и работы последней
недели. Завершённые спеки удаляются; история — в git (`git log --all -- docs/specs/`).

## Нормативные контракты

Ядро и архитектура:

- [Тише чат, плотнее шаги, стабильнее кэш и серия надёжности](./2026-12-21-agent-efficiency-quiet-design.md) — `M3FBYK`, 0.27.2: UI-скрытие narration в `quiet`, стабильная схема тулов и идемпотентные директивы, reliability-серия с порогами

- [architecture v2](./2026-10-12-architecture-v2-design.md) — целевой каркас, инварианты `INV-1…23`
- [architecture v2 — схемы](./2026-10-12-architecture-v2-schematics.md)
- [remove-moe](./2026-10-12-remove-moe-design.md) — почему MoE удалён
- [W1: ModuleHost](./2026-10-13-w1-module-host-design.md)
- [W2: enforcement](./2026-10-13-w2-enforcement-design.md)
- [W3: ConfigStore](./2026-10-13-w3-config-store-design.md)

Безопасность и политика:

- [outbound policy](./2026-10-15-outbound-policy-design.md)
- [corporate data policy](./2026-10-19-corporate-data-policy-design.md)
- [DLP hardening: field-aware, response-side, custom rules и policy actions](./2026-12-16-dlp-hardening-design.md) — `SIHN2M`
- [DLP: подсветка масок в запросе и карточка при наведении](./2026-12-21-dlp-mask-highlight-design.md) — `VP46G2`: `EgressHit.outText`, общий компонент маски, симметричный переход запрос ↔ DLP
- [config encryption v2 (HKDF вместо scrypt)](./2026-12-18-config-encryption-v2-design.md) — legacy-чтение + авто-миграция доменов
- [MMA Enterprise: единое решение и контракт v1](./2026-12-19-mma-enterprise-design.md) — позиционирование, границы доверия, identity/policy/audit, волны

Провайдеры и LLM:

- [provider module](./2026-08-20-provider-module-design.md)
- [reasoning strategy](./2026-10-15-reasoning-strategy-design.md)
- [declarative reasoning capabilities](./2026-12-08-declarative-reasoning-capabilities-design.md) — заменяет эмпирический гейт пробы (INV-R3/R6); `8OTJEY`
- [model certification](./2026-08-05-model-certification-design.md)
- [system prompt v3](./2026-10-31-system-prompt-v3-design.md)

Тулы, документы, команды:

- [plugin registry](./2026-10-07-plugin-registry-design.md)
- [documents module](./2026-10-16-documents-module-design.md)
- [REPL commands UX](./2026-09-22-repl-commands-ux-design.md)
- [turn runtime gate](./2026-10-28-turn-runtime-gate-design.md)

Поверхности:

- [agent service API](./2026-10-08-agent-service-api-design.md)
- [webui sidebar tabs](./2026-09-30-webui-sidebar-tabs-design.md)
- [lsp doctor](./2026-10-02-lsp-doctor-design.md)
- [webui auth: loopback + login form, без токена в URL](./2026-12-11-webui-auth-login-design.md) — `WNS1Z9`: loopback без токена, `POST /api/auth` + HttpOnly cookie, `?token=` отвергнут

## Активные работы

Спеки за последнюю неделю (2026-10-30 …) — текущий контекст, а не вечный контракт:

- [Аудит тулов W2: SSRF редиректов, MCP caps, scope grep/glob, TOCTOU download](./2026-12-11-audit-tools-w2-design.md) — `PE8KC3`: route-перехват браузера, фильтр grep по scope, MCP fs-cap, scope в мемо, define_capability/attach_image декларации, кламп download
- [Security P0: grep RCE, plaintext config secrets, plugin tool declarations](./2026-12-11-audit-security-p0-design.md) — `QRLI22`: `-e`/`--` в argv, единый encrypt+atomic+merge writer, `webhookSecret` в redact, plugin `security.caps`, раскрытие `~`/`$HOME`/`%USERPROFILE%`
- [audit memory](./2026-12-11-audit-memory-design.md) — `96OZ1W`: границы кешей/буферов (documents jobs, list-cache, OTel, MCP, ZIP, per-file cap) и единая очистка сессии в сервисе
- [audit WebUI/MCP W2](./2026-12-11-audit-webui-mcp-w2-design.md) — `LVD1PY`: единый `command` SSE, TTL вопроса, капы тела + семафор, untrusted MCP, MCP через `fetchOutbound`, рамка и try/catch скиллов, `fileFor` в memory delete
- [serve interactive prompt profile](./2026-12-08-serve-interactive-prompt-profile-design.md) — компактный честный харнесс для интерактивных задач `mma serve`
- [service readiness и исход задачи](./2026-12-09-serve-readiness-and-task-outcome-design.md) — `FJQGCB`: `/v1/ready` без залипания на таймауте, терминальный `service_task` в журнале
- [audit core (2026-12-11)](./2026-12-11-audit-core-design.md) — `3P9K6Q`: hard-drop без пустого сокращения, supersede директив, fingerprint после lazy-блоков, OTel span на throw
- [audit test-run budget](./2026-10-30-audit-test-run-budget-design.md)
- [critic latency](./2026-10-30-critic-latency-design.md)
- [DLP tool identifiers](./2026-10-30-dlp-tool-identifiers-design.md)
- [multiline fidelity](./2026-10-30-multiline-fidelity-design.md)
- [plan-check path scope](./2026-10-30-plan-check-path-scope-design.md)
- [retract only on re-answer](./2026-10-30-retract-only-on-reanswer-design.md)
- [retract visibility](./2026-10-30-retract-visibility-design.md)
- [webui provider single source](./2026-10-30-webui-provider-single-source-design.md)
- [webui theme persistence](./2026-10-30-webui-theme-persistence-design.md)
- [live data grounding guidance](./2026-10-31-live-data-grounding-guidance-design.md)
- [token speed](./2026-10-31-token-speed-design.md)
- [webui sounds](./2026-10-31-webui-sounds-design.md)
- [approve token](./2026-11-01-approve-token-design.md)
- [compaction history capacity](./2026-11-01-compaction-history-capacity-design.md)
- [document source bytes](./2026-11-01-document-source-bytes-design.md)
- [experts model selection](./2026-11-01-experts-model-selection-design.md)
- [LSP pool recovery](./2026-11-01-lsp-pool-recovery-design.md)
- [DLP transparency and coverage](./2026-11-02-dlp-transparency-and-coverage-design.md)
- [local provider taint](./2026-11-02-local-provider-taint-design.md)
- [subagent scope entries](./2026-11-02-subagent-scope-entries-design.md)
- [critic evidence provenance](./2026-11-03-critic-evidence-provenance-design.md)
- [final typecheck gate](./2026-11-03-final-typecheck-gate-design.md)
- [language adapters](./2026-11-03-language-adapters-design.md)
- [loopback web access](./2026-11-03-loopback-web-access-design.md)
- [memory validator](./2026-11-03-memory-validator-design.md)
- [pre-write check](./2026-11-03-pre-write-check-design.md)
- [skill usage top](./2026-11-03-skill-usage-top-design.md)
- [web build gate](./2026-11-03-web-build-gate-design.md)
- [webui latency](./2026-11-04-webui-latency-design.md)
- [observability gaps](./2026-11-05-observability-gaps-design.md)
- [webui activity phase](./2026-11-05-webui-activity-phase-design.md)
- [critic transparency and fixes](./2026-11-05-critic-transparency-and-fixes-design.md)
- [monolith split](./2026-11-10-monolith-split-design.md) — полное разделение UI / runtime
- [build composition](./2026-11-26-build-composition-design.md) — декларативная сборка edition поверх ядра
- [web search provider](./2026-11-18-web-search-provider-design.md) — выбор источника `web_search`: duckduckgo / tavily / searxng
- [MMA — Управление качеством агента](./2026-11-20-agent-quality-control-design.md)
- [Редактирование возможностей модели через `mma web`](./2026-11-20-web-model-capabilities-design.md)
- [Recovery-сабагент на повторяющиеся ошибки тулов](./2026-11-21-recovery-subagent-design.md)
- [Харнесс под локальные квантованные модели](./2026-11-22-local-model-harness-fit-design.md)
- [Явное обновление списка моделей](./2026-11-23-models-force-refresh-design.md)
- [Эффективность research-прогона](./2026-11-23-research-loop-efficiency-design.md)
- [Web UI: вложения и capability-gated загрузки](./2026-11-23-webui-attachments-design.md)
- [Откат правок файлов агентом](./2026-11-24-file-rollback-design.md)
- [Стартовый контекст: лог, конфиг, карта и тулы](./2026-11-26-startup-context-prompt-design.md) — разбор 8VJYKE; три волны фиксов
- [Системный промпт: схема тулов vs знание](./2026-11-27-system-prompt-tool-cognition-design.md) — FRW4AG: ветка 2MVWGL, метрики и план волн
- [AGENTS.md: промпт и веб-вызов `/init`](./2026-11-30-web-init-agents-md-design.md) — 17M1HE, одна поверхность онбординга
- [Harness inspect: `show`/`diff`/`validate`](./2026-12-01-harness-inspect-design.md) — H18.1, CLI-контракт до кода
- [Назначение LLM-вызова (`purpose`)](./2026-12-01-llm-request-purpose-design.md) — `agent`/`title`/`critic` в снимке; harness без эвристики
- [Модель конфигурации: registry + слои патчей](./2026-12-01-config-profile-model-design.md) — H02, решение до BC0/BC1
- [Вкладка Changes: git-действия через approval](./2026-12-01-web-git-actions-design.md) — stage/unstage/commit/discard, оплата `git-actions-ui-v2`
- [Service tier/scopes: проверенный principal](./2026-12-01-service-tier-scopes-design.md) — HMAC-токен control plane, scopes на маршрутах, fail closed
- [mma web: UI плагинов, очередь+чат и SSE-контракт](./2026-12-02-webui-plugin-ui-sse-design.md) — эпик 895FRP: блоки `mma-web-ui`, `ui_block`/`queue`, разблокирует DTR1CE/8U9MDH/W3
- [mma web: UI плагинов только в финальном ответе](./2026-12-03-webui-plugin-ui-final-answer-design.md) — I23JT5: блоки хода до `turn_end` не видны, `anchor` не позиция
- [mma web: один UI-блок плагина в ленте](./2026-12-03-webui-plugin-ui-compact-design.md) — 3BB3F7: последний по emit виден, остальные за одной строкой-тогглом
- [Steering: подмешивание сообщения в текущий ход](./2026-12-03-agent-steering-design.md) — замена `chat` на `steer`, инбокс в `RunPool`, границы инъекции; задача JDGWXM
- [Поиск по workspace: честная деградация при ошибках чтения](./2026-12-04-search-fs-degradation-design.md) — 8A6313: `readErrors` в результате, `/api/search` → 500 + `module_degraded`, ENOENT — нормальная гонка
- [Edition-панели настроек: контракт `GET /api/config`](./2026-12-04-edition-panels-contract-design.md) — PF38UL: аддитивное `editionPanels`, без манифеста поле отсутствует, пустой allowlist fail closed
- [Narration-gate: молчаливый tool-батч не исполняется](./2026-12-05-tool-narration-gate-design.md) — ses_mxa3zq2s: пре-исполнительный гейт, `NARRATION_GATE_RETRIES=2`, fail-safe на 3-м пакете
- [Destructive scope: delete/move только по именам текущего хода](./2026-12-05-destructive-scope-guard-design.md) — M18W86: named/touched/approve, question не расширяет scope, bash destructive → файловый тул
- [Кодовые имена релизов](./2026-12-05-release-codenames-design.md) — реестр версия→имя, подпись в CLI/вебе/CHANGELOG; `0.26.6` = `Service way`
- [Планировщик заданий для плагинов](./2026-12-05-plugin-scheduler-design.md) — `onLoad`, `ctx.scheduler`, jobs-файл, croner + lock, guard на вызовы модели
- [Процессы между сессиями и выход MMA](./2026-12-05-process-cross-session-design.md) — GWY5ZI: `/api/processes/all`, внутренние табы, killAll на exit
- [По-сессионные скиллы](./2026-12-05-per-session-skills-design.md) — BAVA45: форк `SkillsModule` на раннер, `ToolContext.skillsModule`, `sessionId` в SSE/REST; отменяет спеку индикатора 2026-11-11
- [mma web: ручное включение/выключение скиллов](./2026-12-17-webui-skills-toggle-design.md) — `POST /api/skills/:name`, `setSkillLoaded`, `suppressed` для автозагрузки, тумблер в панели «Навыки»
- [Группы ключей в настройках плагинов](./2026-12-06-plugin-settings-groups-design.md) — опциональный `group` в `settingsSchema`, секции в подстранице, без новых i18n-ключей
- [Наблюдаемость контекста субагента](./2026-12-07-subagent-context-observability-design.md) — `kind:"context"`, `end.context`, чип/кольцо/суффикс, `subctx` в терминале
- [Persistent Goal](./2026-12-07-persistent-goal-design.md) — `PZVO4Z` (H05): цель как поставщик улики в `finalAudit`, `goal_verifier_degraded`, INV-22
- [Evidence Handle](./2026-12-07-evidence-handle-design.md) — `ev:web:<hash>`, якоря `#s:n`/`#e:n`, единый нормализатор, `next: evidence_query`; волна 1 — инфраструктура
- [MMART: оверлей «играет музыка»](./2026-12-07-mascot-music-overlay-design.md) — один маскот, наушники+нотки поверх всех 25 состояний, SSE `now_playing`
- [MMART: ритм трека и качание в такт](./2026-12-10-mascot-rhythm-design.md) — `bpm` из метаданных, фаза на клиенте, `tap-sync`, качание свободных состояний
- [Слой решений (Jev / System One)](./2026-12-10-decision-layer-design.md) — `63CYXX`: отдельный домен `decision.*` (выключен по умолчанию), клиент `/v1/systemone`, проба `POST /api/decision/test`
- [`jev_decide` — нативный тул решений](./2026-12-10-jev-decide-tool-design.md) — `HP2H89`: компактный typed-ответ, `when`-видимость при `decision.enabled`, бейдж JEV, экспериментально
- [Аудит-гигиена гейтов: i18n, DEBT, TODO, e2e](./2026-12-11-audit-gates-design.md) — `JG4DQ3`: i18n-скан стоков, DEBT по tests, TODO-гейт, `skipIf(!hasChromium)`, явное исключение e2e
- [Аудит config/build](./2026-12-11-audit-config-design.md) — `21IYK3`: fail-closed policy, атомарный staging edition, честный реестр и общий helper порядка слоёв
- [Аудит LLM-стрима](./2026-12-11-audit-llm-stream-design.md) — `HPLL1O`: хвост потока, tool_calls на `stop`, матч модели, ретраи/таймеры, диагностика
- [Fail-open аудит: тихие catch → диагностика](./2026-12-11-audit-failopen-design.md) — `B3JS65`: webhook DLP-block, MCP `isError`, lock busy/error, corrupt/absent кэши, логи webui/llm
- [Аудит фронтенда: строгая SSE-маршрутизация и устаревшее состояние](./2026-12-11-audit-frontend-design.md) — MQ2WO9: `feedForEventStrict`, сверка вкладки после `await`, guard/timer/фокус/ARIA
- [Аудит Session/WebUI: traversal, URIError, Host allowlist, cross-project](./2026-12-11-audit-session-webui-design.md) — `CPVSSF`: валидация id, safe decode, Host allowlist + токен по умолчанию, inWorkspace, favicon-jail, daemon-капы
- [Subagent health и формат tasks.list](./2026-12-14-subagent-health-and-task-list-design.md) — `1KL6ZS`: API-only сабагент не провал, компактные строки задач с абсолютным `total`/`nextSkip`
- [Resume-контекст и tool-output](./2026-12-14-resume-context-and-tool-output-design.md) — `FDJG0A`: seed истории на bootstrap, компактный `tasks.get`, inline-скрипты, лимит `write_file`
- [Плагинный финальный гейт](./2026-12-14-plugin-final-gate-design.md) — `B5XLXF`: `onBeforeFinal` и PFT DoD, финал не принимается при незакрытом чеклисте
