/**
 * @param {{ title: string; content: string }} note
 */
export function fieldsToDocumentText(note) {
  return note.content ? `${note.title}\n${note.content}` : note.title;
}

/**
 * @param {string} value
 */
export function documentTextToFields(value) {
  const normalized = value.replace(/\r\n?/g, "\n");
  const firstBreak = normalized.indexOf("\n");

  if (firstBreak < 0) {
    return { title: normalized, content: "" };
  }

  return {
    title: normalized.slice(0, firstBreak),
    content: normalized.slice(firstBreak + 1),
  };
}
