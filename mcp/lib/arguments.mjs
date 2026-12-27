// 도구를 부르기 전에 도구 정의(inputSchema)에 적은 필수 인자·형식·고를 수 있는 값을 확인한다.
// 틀린 인자를 조용히 무시하면 기본값으로 실행돼, 요청과 다른 결과를 "완료"로 알리게 된다.
// "4"처럼 숫자로 읽히는 글자, "true"·"false", 비워 둔 값은 지금까지처럼 받는다.
// music-chart·pixai·google flow 세 레포가 같은 파일을 쓴다. 고치면 세 곳을 같이 바꾼다.

const matches = {
  string: v => typeof v === "string" || (typeof v === "number" && Number.isFinite(v)) || typeof v === "boolean",
  number: v => (typeof v === "number" || (typeof v === "string" && v.trim() !== "")) && Number.isFinite(Number(v)),
  boolean: v => typeof v === "boolean" || v === "true" || v === "false",
  array: v => Array.isArray(v),
  object: v => typeof v === "object" && !Array.isArray(v)
};
matches.integer = matches.number;

const names = { string: "글자", number: "숫자", integer: "숫자", boolean: "true 또는 false", array: "배열", object: "객체" };

// 도구 정의에는 없지만 코드가 계속 받아 주는 옛 이름.
const OLD_NAMES = ["outputName", "filename"];

const isListed = (choices, value) =>
  choices.some(choice => choice === value || (typeof choice === "number" && typeof value === "string" && value.trim() !== "" && Number(value) === choice));

/** 문제가 있으면 알릴 문구, 없으면 null. 모르는 도구는 부르는 쪽이 알린다. */
export function findArgumentError(tools, name, args) {
  const schema = tools.find(t => t.name === name)?.inputSchema;
  if (!schema) return null;
  if (typeof args !== "object" || args === null || Array.isArray(args)) return "인자는 객체여야 합니다.";

  const properties = schema.properties ?? {};
  for (const key of schema.required ?? []) {
    const value = args[key];
    if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
      return `${key} 인자가 필요합니다.`;
    }
  }
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(properties, key) && !OLD_NAMES.includes(key)) {
      return `${key} 인자는 없습니다. 쓸 수 있는 인자: ${Object.keys(properties).join(", ") || "없음"}`;
    }
  }
  for (const [key, rule] of Object.entries(properties)) {
    const value = args[key];
    if (value === undefined || value === null) continue;
    if (matches[rule.type] && !matches[rule.type](value)) return `${key} 인자는 ${names[rule.type]}이어야 합니다.`;
    if (Array.isArray(rule.enum) && value !== "" && !isListed(rule.enum, value)) {
      return `${key} 인자는 다음 중 하나여야 합니다: ${rule.enum.join(", ")}`;
    }
    if (Array.isArray(value) && Array.isArray(rule.items?.enum) && !value.every(item => isListed(rule.items.enum, item))) {
      return `${key} 배열에는 다음 값만 넣을 수 있습니다: ${rule.items.enum.join(", ")}`;
    }
  }
  return null;
}
