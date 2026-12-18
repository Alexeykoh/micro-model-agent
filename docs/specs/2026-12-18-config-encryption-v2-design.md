# Шифрование конфига: формат v2 (HKDF) — design

Дата: 2026-12-18. Статус: действует (beta).

## Проблема

`encryptString` / `decryptString` (`src/modules/security/encryption.ts`) использовали
`scryptSync` дважды на каждое значение (enc-ключ и HMAC-ключ). При загрузке
`provider.json` с несколькими секретами это давало 8 синхронных scrypt на каждый
старт (~0.6 с). Мастер-ключ в `.encryption-key` — 32 случайных байта, поэтому
scrypt здесь не защищает от перебора пароля, а только растягивает уже случайный
ключ.

## Контракт

- **Формат v2:** `v2:<salt>:<iv>:<authTag>:<ciphertext>` (base64-поля; salt 16B,
  iv 16B, tag 32B). Шифр: AES-256-CBC + HMAC-SHA256 по `iv || ciphertext`.
- **KDF:** HKDF-SHA256 (`hkdfSync`) из 32-байтного ключа файла, соль — salt
  значения, info `mma-config-encryption-v2`, длина 64B → encKey (0..32),
  hmacKey (32..64). `scryptSync` для v2 не вызывается.
- **Legacy-чтение:** `salt:iv:authTag:ciphertext` (4 поля) расшифровывается
  прежним способом (scrypt × 2), для совместимости.
- **`isEncryptedString`:** распознаёт оба формата; `isLegacyEncryptedString` —
  только legacy.
- **Миграция доменов:** `loadDomainFiles` (`src/config/domains.ts`) после
  успешной расшифровки legacy-значения перешифровывает домен в v2 и пишет
  атомарно (`writeFileAtomic`). Ошибка записи не валит `loadConfig` — legacy
  остаётся до следующего старта. Если расшифровка не удалась (или legacy
  остался в результате), файл не перезаписывается.
- **Новые записи** (`saveConfig`/`writeDomainSubset`) всегда пишут v2.

## Инварианты и проверки

- `tests/security/encryption.test.ts`: round-trip v2, legacy-чтение, подмена
  шифртекста/неверный ключ → `Authentication failed`, детекция форматов.
- `tests/config/domain-encryption-v2.test.ts`: legacy-файл расшифровывается,
  после load файл содержит `v2:` и не содержит legacy, повторный load работает.
- `tests/config/domain-decrypt-signal.test.ts`: битый ключ/decrypt по-прежнему
  эмитит `config_degraded` и не перезаписывает файл.
- Существующие `session-encryption`/`at-rest`/`changes-encryption` тесты
  проходят без изменений (используют тот же API).
