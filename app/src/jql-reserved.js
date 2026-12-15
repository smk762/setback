// Words Jira reserves in JQL and text search. Never use one as a project key, a search alias, an entity
// property key or a custom field name: `project = FIELD` is a JQL syntax error unless the key is quoted,
// which broke Rovo's own search on the first demo project. Matching is case-insensitive.
// Source: https://support.atlassian.com/jira-software-cloud/docs/search-syntax-for-text-fields/ (read 1 Dec 2026).
export const JQL_RESERVED_WORDS = new Set(
  `a an abort access add after alias all alter and any are as asc at audit avg be before begin between
  boolean break but by byte catch cf char character check checkpoint collate collation column commit connect
  continue count create current date decimal declare decrement default defaults define delete delimiter desc
  difference distinct divide do double drop else empty encoding end equals escape exclusive exec execute
  exists explain false fetch file field first float for from function go goto grant greater group having
  identified if immediate in increment index initial inner inout input insert int integer intersect
  intersection into is isempty isnull it join last left less like limit lock long max min minus mode modify
  modulo more multiply next no noaudit not notin nowait null number object of on option or order outer
  output power previous prior privileges public raise raw remainder rename resource return returns revoke
  right row rowid rownum rows select session set share size sqrt start strict string subtract such sum
  synonym table that the their then there these they this to trans transaction trigger true uid union unique
  update user validate values view was when whenever where while will with`
    .split(/\s+/)
    .filter(Boolean),
);

export const isJqlReserved = (word) => JQL_RESERVED_WORDS.has(String(word).trim().toLowerCase());
