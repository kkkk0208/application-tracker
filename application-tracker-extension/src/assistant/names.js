// Shared by local matching and AI pairing. No network or storage access.
const text = (value) => typeof value === "string" ? value : "";
const COMPOUND_SURNAMES = ["欧阳", "司马", "上官", "诸葛", "东方", "皇甫", "尉迟", "公孙", "慕容", "长孙", "宇文", "司徒", "夏侯", "轩辕", "令狐", "钟离", "闾丘", "澹台", "申屠", "太史", "端木", "南宫", "西门", "独孤", "呼延", "百里"];
export function splitName(fullName, part) {
  if (!["surname", "given_name"].includes(part)) return "";
  const name = text(fullName).trim();
  if (/\p{Script=Han}/u.test(name)) {
    const characters = [...name];
    if (characters.length < 2) return "";
    const length = COMPOUND_SURNAMES.some((surname) => name.startsWith(surname)) ? 2 : 1;
    return (part === "surname" ? characters.slice(0, length) : characters.slice(length)).join("").trim();
  }
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length < 2) return "";
  return part === "surname" ? words.at(-1) : words.slice(0, -1).join(" ");
}
