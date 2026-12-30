/**
 * Field-aware правила DLP: классификация значений по имени поля/переменной.
 * Ключи объектов и идентификаторы не маскируются — только значения.
 */
import type { DataPolicyConfig } from "./types";

/** Нормализация имени поля: lower, без кавычек/скобок, разделители убраны. */
export function normalizeFieldName(name: string): string {
  const last = name.trim().replace(/^["'[]+|["'\]]+$/g, "").split(".").pop() ?? "";
  return last.toLowerCase().replace(/[_-]/g, "");
}

/** Полное dotted-имя поля для матчинга пользовательских правил. */
export function normalizeFieldPath(path: string): string {
  return path
    .split(".")
    .map((part) => part.trim().replace(/^["'[]+|["'\]]+$/g, "").toLowerCase())
    .filter(Boolean)
    .join(".");
}

const SECRET_FIELDS = new Set([
  "password",
  "пароль",
  "секрет",
  "токен",
  "passwd",
  "pwd",
  "secret",
  "token",
  "accesstoken",
  "refreshtoken",
  "apikey",
  "clientsecret",
  "privatekey",
  "authorization",
  "credentials",
  "credential",
  "cookie",
  "sessionkey",
  "webhooksecret",
  "bearer",
  "secretkey",
  "passphrase",
  "passcode",
  "secretaccesskey",
  "awssecretaccesskey",
  "awsaccesskeyid",
  "accesskey",
  "accountkey",
  "sharedaccesskey",
  "sastoken",
  "connectionstring",
  "databaseurl",
  "dburl",
  "dsn",
  "bindpassword",
  "bindpwd",
  "userpassword",
  "unicodepwd",
  "msmcsadmpwd",
  "ntlmhash",
  "lmhash",
  "passwordhash",
  "keytab",
  "krbtgthash",
  "apisecret",
  "authkey",
  "encryptionkey",
  "signingkey",
  "sessiontoken",
  "idtoken",
  "bearertoken",
]);

const PII_FIELDS = new Set([
  "fullname",
  "fio",
  "lastname",
  "firstname",
  "middlename",
  "surname",
  "givenname",
  "familyname",
  "username",
  "login",
  "логин",
  "userlogin",
  "email",
  "mail",
  "phone",
  "phonenumber",
  "mobile",
  "tel",
  "telephone",
  "passport",
  "passportnumber",
  "passportseries",
  "snils",
  "inn",
  "ogrn",
  "unp",
  "iban",
  "cardnumber",
  "creditcard",
  "address",
  "street",
  "addr",
  "postaladdress",
  "birthdate",
  "birthday",
  "dob",
  "dateofbirth",
  // Active Directory / LDAP (sAMAccountName, userPrincipalName, …).
  "samaccountname",
  "userprincipalname",
  "distinguishedname",
  "objectguid",
  "objectsid",
  "sidhistory",
  "cn",
  "displayname",
  "mailnickname",
  "memberof",
  "manager",
  "department",
  "employeenumber",
  "employeeid",
  "serviceprincipalname",
  "homedirectory",
  "telephonenumber",
  "mobilephone",
  "ipphone",
  "proxyaddresses",
  "altsecurityidentities",
  "streetaddress",
  "homeaddress",
  "postalcode",
]);

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .toLowerCase()
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`);
}

function matchesFieldList(field: string, fullPath: string, list: readonly string[] | undefined): boolean {
  if (!list || list.length === 0) return false;
  const normField = normalizeFieldName(field);
  const normFull = normalizeFieldPath(fullPath);
  for (const raw of list) {
    const entry = String(raw).trim();
    if (!entry) continue;
    if (entry.includes(".")) {
      if (globToRegExp(normalizeFieldPath(entry)).test(normFull)) return true;
      continue;
    }
    const normEntry = normalizeFieldName(entry);
    if (entry.includes("*") || entry.includes("?")) {
      if (globToRegExp(normEntry).test(normField)) return true;
    } else if (normEntry === normField) {
      return true;
    }
  }
  return false;
}

/** Класс чувствительности по имени поля: secret важнее pii; undefined — обычное поле. */
export function fieldClassFor(
  key: string,
  config: DataPolicyConfig,
  fullPath?: string,
): "secret" | "pii" | undefined {
  const field = normalizeFieldName(key);
  if (!field) return undefined;
  const path = fullPath ?? key;
  if (matchesFieldList(field, path, config.secretFields) || SECRET_FIELDS.has(field)) return "secret";
  if (matchesFieldList(field, path, config.sensitiveFields) || PII_FIELDS.has(field)) return "pii";
  return undefined;
}

/** Является ли значение уже готовой DLP-маской (идемпотентность). */
export function isPolicyMask(value: string): boolean {
  const v = value.trim();
  return /^\[[A-Z][A-Z-]*\]$/.test(v) || /^<[A-Z]+:[^>]+>$/.test(v) || /^\*{3,}$/.test(v);
}
