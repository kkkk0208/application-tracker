// Salary values are copied only after their declared terms agree. This module
// performs no currency, pay-period or amount-scale conversions.
const normalize = (value) => String(value ?? "").normalize("NFKC").replace(/[‘’ʼ]/g, "'").toLowerCase().replace(/\s+/g, " ").trim();
const NAME = /薪资|薪酬|薪水|工资|年薪|月薪|周薪|日薪|时薪|起薪|总包|底薪|\b(?:salary|wages?|compensation)\b/i;
const DIRECT = /^(?:(?:最低|最高|最少|最多|期望|预期|意向|税前|税后|到手|实发)*\s*(?:年薪|月薪|周薪|日薪|时薪|起薪|起始薪资|起始工资|起始薪水|薪资|薪酬|薪水|工资|底薪|总包)(?:要求|期望)?|(?:minimum |maximum |expected |desired |starting |annual |yearly |monthly |weekly |daily |hourly |gross |net |base |basic |total )*(?:salary|wages?|pay|compensation)(?: expectations?| requirements?)?)$/i;
const PERIOD = [["year", /年薪|年收入|每年|按年|\/\s*年|\b(?:annual(?:ly)?|yearly)\b|per\s+(?:year|annum)|\bp\.?\s*a\.?\b/], ["month", /月薪|月收入|每月|按月|\/\s*月|\bmonthly\b|per\s+month|\bp\.?\s*m\.?\b/],
  ["week", /周薪|每周|\/\s*周|\bweekly\b|per\s+week/], ["day", /日薪|每天|每日|\/\s*(?:日|天)|\bdaily\b|per\s+day/], ["hour", /时薪|每小时|\/\s*(?:小时|时)|\bhourly\b|per\s+hour/]];
const CURRENCY = [["CNY", /人民币|(?<![a-z])(?:rmb|cny)(?![a-z])/], ["HKD", /港币|港元|(?<![a-z])hkd(?![a-z])|hk\$/], ["USD", /美元|美金|(?<![a-z])usd(?![a-z])|us\$/],
  ["GBP", /英镑|(?<![a-z])gbp(?![a-z])|£/], ["EUR", /欧元|(?<![a-z])eur(?![a-z])|€/], ["JPY", /日元|(?<![a-z])jpy(?![a-z])/], ["AUD", /澳元|澳币|(?<![a-z])aud(?![a-z])/],
  ["CAD", /加元|加拿大元|(?<![a-z])cad(?![a-z])/], ["SGD", /新加坡元|新币|(?<![a-z])sgd(?![a-z])/]];
const DISPLAY = { year: "年薪", month: "月薪", week: "周薪", day: "日薪", hour: "时薪", gross: "税前", net: "税后", "1": "元/基本金额单位", "1000": "千", "10000": "万", total: "总包", base: "底薪", included: "含奖金", excluded: "不含奖金", additional: "另加奖金", min: "最低", max: "最高" };
const DIMENSION = { period: "薪资周期", tax: "税前或税后口径", currency: "币种", scale: "金额单位", component: "总包或底薪口径", bonus: "奖金口径", payments: "一年几薪", bound: "最低或最高口径" };
const NEGOTIABLE = /^(?:面议|negotiable)$/i;
const matches = (text, rules) => rules.filter(([, pattern]) => pattern.test(text)).map(([key]) => key);
const unitText = (field) => typeof field?.constraints?.salaryUnit === "string" ? field.constraints.salaryUnit : "";
export function isSalaryField(field) {
  const label = normalize(field?.label);
  if (/工资卡|薪资卡|薪酬卡|发放(?:账户|账号)|(?:salary|payroll)\s+(?:bank\s+)?(?:account|card)|银行卡/.test(label)) return false;
  if (/^(?:(?:您|你)?(?:是否|能否|有无)|(?:do|does|did|is|are|can|will|would)\b|how\s+(?:do|does)\b)/.test(label) && !isDirectSalaryQuestion(label)) return false;
  return NAME.test(label) || /\bpay\b/.test(label) && isDirectSalaryQuestion(label) || Boolean(unitText(field).trim());
}

function terms(value) {
  const text = normalize(value);
  const currency = matches(text, CURRENCY);
  // A bare 元, $ or ¥ is never promoted to a country-specific currency.
  if (/\$/.test(text) && !currency.some((code) => ["USD", "HKD", "AUD", "CAD", "SGD"].includes(code))) currency.push("$-unspecified");
  if (/[¥￥]/.test(text) && !currency.some((code) => ["CNY", "JPY"].includes(code))) currency.push("¥-unspecified");
  if (!currency.length && /元/.test(text)) currency.push("yuan-unspecified");
  const scale = [];
  if (/万|(?<![a-z])w(?![a-z])/.test(text)) scale.push("10000");
  if (/千|(?<![a-z])k(?![a-z])/.test(text)) scale.push("1000");
  if (!scale.length && (/元|币/.test(text) || currency.length)) scale.push("1");
  const negativeBonus = /不含奖金|不包含奖金|不包括奖金|excluding\s+bonus|without\s+bonus|bonus\s+excluded/g;
  const withoutNegativeBonus = text.replace(negativeBonus, "");
  const payments = [...text.matchAll(/(\d+(?:\.\d+)?)\s*(?:薪|个月(?:工资|薪资|薪水)|[- ]?months?\s+(?:salary|pay)|\s+salaries)/g)].map((match) => String(Number(match[1])));
  return {
    period: matches(text, PERIOD), tax: matches(text, [["gross", /税前|\bgross\b|before\s+tax|pre.tax/], ["net", /税后|到手|实发|\bnet\b|after\s+tax|post.tax/]]), currency, scale,
    component: matches(text, [["total", /总包|总薪酬|总收入|total\s+(?:compensation|package|pay)|\bctc\b/], ["base", /底薪|基本工资|基本薪资|\bbase\b|\bbasic\b|base\s+(?:salary|pay)|basic\s+salary/]]),
    bonus: [...(/不含奖金|不包含奖金|不包括奖金|excluding\s+bonus|without\s+bonus|bonus\s+excluded/.test(text) ? ["excluded"] : []), ...matches(withoutNegativeBonus, [["included", /含奖金|包含奖金|奖金在内|including\s+bonus|incl\.?\s+bonus|bonus\s+included/], ["additional", /另加奖金|另有奖金|加奖金|plus\s+bonus/]])],
    payments, bound: matches(text, [["min", /最低|最少|下限|不低于|\b(?:minimum|min)\b|at\s+least/], ["max", /最高|最多|上限|不超过|\b(?:maximum|max)\b|at\s+most/]])
  };
}
function mergedTerms(...values) {
  const combined = {};
  for (const value of values) for (const [key, entries] of Object.entries(terms(value))) combined[key] = [...new Set([...(combined[key] || []), ...entries])];
  return combined;
}
const fieldTerms = (field) => mergedTerms(field?.label, unitText(field));
const only = (terms, key) => terms[key]?.length === 1 ? terms[key][0] : "";
const conflict = (terms) => Object.entries(terms).find(([, values]) => values.length > 1)?.[0];
const reject = (reason) => ({ ok: false, answer: "", reason });
function conflictReason(terms, source) {
  const dimension = conflict(terms);
  return dimension ? `${source}里的${DIMENSION[dimension]}有冲突，请先明确口径` : "";
}
function different(dimension, wanted, provided) {
  if (!provided) return dimension === "period" ? "资料里的薪资没写是年薪、月薪、周薪、日薪还是时薪" : `资料里的薪资没写${DIMENSION[dimension]}`;
  if (/unspecified$/.test(wanted) || /unspecified$/.test(provided)) return "币种符号没有明确币种，不能推定为人民币、港币或美元";
  return `网页要求${DISPLAY[wanted] || wanted}，资料是${DISPLAY[provided] || provided}；本次不换算${DIMENSION[dimension]}`;
}
function questionAgreement(asked, provided) {
  for (const dimension of Object.keys(asked)) {
    const wanted = only(asked, dimension), source = only(provided, dimension);
    if (wanted && source && wanted !== source) return different(dimension, wanted, source);
    // These qualifiers change the question itself, not merely its unit. Missing
    // them on either side cannot establish equivalent salary questions.
    if (["component", "bonus", "payments", "bound"].includes(dimension) && wanted !== source) return wanted ? `资料里的薪资没写${DIMENSION[dimension]}` : `网页未注明${DIMENSION[dimension]}，不能复用这条有该限定的答案`;
  }
  return "";
}
export function salaryQuestionsCompatible(field, sourceQuestion = "", sourceSalaryUnit = "") {
  const asked = fieldTerms(field), source = mergedTerms(sourceQuestion, sourceSalaryUnit);
  const reason = conflictReason(asked, "网页") || conflictReason(source, "原问题") || questionAgreement(asked, source);
  return reason ? reject(reason) : { ok: true, answer: "", reason: "" };
}

// Strictly recognize salary titles without deleting their qualifiers from the
// actual question. Unknown subjects/conditions in notes remain unrecognized.
export function isDirectSalaryQuestion(label) {
  let text = normalize(label).replace(/\b(hk|us)\$/g, (_, country) => country === "hk" ? "hkd" : "usd").replace(/^[*\s]+|[?？:*\s]+$/g, "").replace(/^\d{1,2}\s*[.、)]\s*/, "");
  if (text === "pay") return false;
  text = text.replace(/\(([^()]*)\)/g, (whole, note) => {
    const residue = note.replace(/\d+(?:\.\d+)?\s*(?:薪|个月(?:工资|薪资|薪水)|[- ]?months?\s+(?:salary|pay)|\s+salaries)/g, "").replace(/人民币|港币|港元|美元|美金|英镑|欧元|日元|澳元|澳币|加元|新加坡元|新币|起始薪资|起始工资|起始薪水|起薪|税前|税后|到手|实发|年薪|年收入|月薪|月收入|周薪|日薪|时薪|每年|每月|每周|每天|每日|每小时|小时|总包|底薪|含奖金|不含奖金|另加奖金|单位|金额|按|元|币|万|千|年|月|周|日|天|薪/g, "")
      .replace(/\b(?:rmb|cny|hkd|usd|gbp|eur|jpy|aud|cad|sgd|gross|net|starting|annual|annually|yearly|monthly|weekly|daily|hourly|per|annum|year|month|week|day|hour|before|after|pre|post|tax|base|basic|salary|pay|total|compensation|package|including|excluding|without|plus|incl|bonus|included|excluded|minimum|maximum|min|max|k|w)\b/g, "")
      .replace(/[\s,，;；:：/.$¥￥£€+-]/g, "");
    return residue ? whole : "";
  }).trim();
  return DIRECT.test(text);
}

function oneAmount(value) {
  const text = normalize(value).replace(/\d+(?:\.\d+)?\s*(?:薪|个月(?:工资|薪资|薪水)|[- ]?months?\s+(?:salary|pay)|\s+salaries)/g, "");
  const amounts = [...text.matchAll(/(?<![\d.,])[-+]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?![\d.,])/g)];
  if (amounts.length !== 1 || !Number.isFinite(Number(amounts[0][0].replace(/,/g, ""))) || Number(amounts[0][0].replace(/,/g, "")) < 0) return null;
  const amount = amounts[0];
  let residue = text.slice(0, amount.index) + " " + text.slice(amount.index + amount[0].length);
  residue = residue.replace(/(?:hk|us)\$/g, "").replace(/不包含奖金|不包括奖金|不含奖金|包含奖金|含奖金|另加奖金|另有奖金|加奖金|总薪酬|总收入|总包|基本工资|基本薪资|底薪|人民币|新加坡元|港币|港元|美元|美金|英镑|欧元|日元|澳元|澳币|加拿大元|加元|新币|税前|税后|到手|实发|最低|最高|最少|最多|下限|上限|不低于|不超过|起始薪资|起始工资|起始薪水|起薪|期望|预期|意向|薪资|薪酬|薪水|工资|年收入|月收入|年薪|月薪|周薪|日薪|时薪|每小时|每年|每月|每周|每天|每日|小时|单位|金额|按|元|币|万|千|年|月|周|日|天/g, "")
    .replace(/(?<![a-z])(?:rmb|cny|hkd|usd|gbp|eur|jpy|aud|cad|sgd)(?![a-z])/g, "")
    .replace(/\b(?:expected|desired|starting|salary|salaries|wage|wages|pay|compensation|expectation|expectations|gross|net|before|after|tax|pre|post|annual|annually|yearly|monthly|weekly|daily|hourly|per|annum|year|month|week|day|hour|minimum|maximum|min|max|at|least|most|base|basic|total|package|ctc|including|excluding|without|with|plus|bonus|included|excluded|k|w)\b/g, "")
    .replace(/(?<![a-z])[kw](?![a-z])/g, "").replace(/[\s()（）,，;；:：/.$¥￥£€+-]/g, "");
  return residue ? null : String(Number(amount[0].replace(/,/g, "")));
}

export function salaryAnswerFor(field, value, { question = "", salaryUnit = "" } = {}) {
  if (typeof value !== "string" || !value.trim()) return reject("薪资资料没有可用答案");
  const text = value.normalize("NFKC").trim();
  const numeric = field?.type === "number";
  const plainText = !numeric && !["select", "custom-select", "radio", "choice", "checkboxes", "cascader", "date"].includes(field?.kind);
  if (NEGOTIABLE.test(text)) {
    if (plainText) return { ok: true, answer: text, reason: "面议答案仍需核对" };
    if (!numeric && ["select", "custom-select", "radio", "choice"].includes(field?.kind) && !field?.constraints?.multiple) {
      const optionText = (option) => typeof option === "string" ? option : option?.text ?? option?.label ?? "";
      const exact = (field.options || []).filter((option) => !option?.disabled && normalize(optionText(option)) === normalize(text));
      if (exact.length === 1) return { ok: true, answer: optionText(exact[0]), reason: "网页有唯一同字的面议选项，仍请核对" };
      return reject("网页没有唯一可选的同字面议答案，请在网页核对选项");
    }
    return reject(numeric ? "数字输入框不能填写面议或 Negotiable" : "此控件需使用网页选项，不能直接填写面议");
  }
  const asked = fieldTerms(field), source = mergedTerms(question, salaryUnit, value);
  let reason = conflictReason(asked, "网页") || conflictReason(source, "资料") || questionAgreement(asked, source);
  if (reason) return reject(reason);
  for (const dimension of ["period", "tax", "scale", "currency"]) {
    const wanted = only(asked, dimension), provided = only(source, dimension);
    if (wanted && wanted !== provided) return reject(different(dimension, wanted, provided));
  }
  if (!/\d/.test(text)) return reject("薪资答案不是可核对的金额或确切的面议答案");
  if (!numeric) {
    // Context may prove what a stored number means, but the copied answer must
    // not silently lose terms absent from the target question and its units.
    const shown = mergedTerms(field?.label, unitText(field), text);
    for (const dimension of ["period", "tax", "scale", "currency"]) {
      const provided = only(source, dimension);
      if (provided && only(shown, dimension) !== provided) return reject(`原问题注明${DIMENSION[dimension]}，网页和原答案未保留这项限定；请补充完整口径的答案后再用`);
    }
    return { ok: true, answer: text, reason: "薪资口径已核对，仍请确认答案" };
  }
  if (!only(asked, "period")) return reject("网页未注明薪资周期，不能去掉资料里的单位只填数字");
  if (!only(asked, "scale")) return reject("网页未注明金额单位，不能把千、万或 k/W 当成元");
  if (only(source, "tax") && !only(asked, "tax")) return reject("网页未注明税前或税后口径，不能去掉资料里的税前或税后限定只填数字");
  if (only(source, "currency") && !only(asked, "currency")) return reject("网页未注明币种，不能去掉资料里的币种只填数字");
  if (/^[\$¥]-unspecified$/.test(only(source, "currency")) || /^[\$¥]-unspecified$/.test(only(asked, "currency"))) return reject("币种符号没有明确币种，不能推定后只填数字");
  const answer = oneAmount(text);
  if (answer === null) return reject("数字输入框需要单个可解析金额；区间、多个金额或未知单位不能只取一个数字");
  return { ok: true, answer, reason: "相同薪资口径，仅去掉明确单位；仍请核对" };
}
