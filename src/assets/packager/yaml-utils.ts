/**
 * 将字符串折叠为单行并转义为安全的 YAML 单引号标量
 */
export function yamlSingleQuote(value: string): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  return `'${singleLine.replace(/'/g, "''")}'`;
}
