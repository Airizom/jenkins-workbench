const SIMPLE_TYPE =
  /^(string|text|boolean|choice|extendedchoice|multichoice|multiselect|run|file|number|double|integer|long|float|numeric|whide)(?:parameter(?:value|definition)?)?$/i;
const CORE_CLASS =
  /^hudson\.model\.(String|Text|Boolean|Choice|File|Run)Parameter(?:Value|Definition)$/;
const EXTENDED_CHOICE_CLASS =
  /^com\.cwctravel\.hudson\.plugins\.extended_choice_parameter\.(ExtendedChoice)Parameter(?:Value|Definition)$/;

// Retain the package qualifier. A plugin can reuse the simple name of a core class.
type Role = "value" | "definition";
function family(role: Role, type: unknown) {
  if (typeof type !== "string") return;
  if (role === "value" ? /ParameterDefinition$/i.test(type) : /ParameterValue$/i.test(type)) return;
  const token = (SIMPLE_TYPE.exec(type) ??
    CORE_CLASS.exec(type) ??
    EXTENDED_CHOICE_CLASS.exec(type))?.[1].toLowerCase();
  return token;
}

export function safeParameterType(role: Role, first: unknown, second: unknown) {
  const type = family(role, first === undefined ? second : first);
  return type && (second === undefined || family(role, second) === type) ? type : undefined;
}
