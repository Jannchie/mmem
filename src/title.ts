// Plain functions, importable anywhere (a browser too): no Node modules.

/** A title longer than this is cut where it is listed; opening the memory gives all of it. */
export const TITLE_MAX = 200

/** The first line of a memory: what it is listed by. */
export function firstLine(text: string): string {
  const end = text.indexOf("\n")
  return (end < 0 ? text : text.slice(0, end)).trim()
}

/** The title as listed: the first line, cut at `TITLE_MAX` characters. */
export function titleOf(text: string): string {
  const chars = [...firstLine(text)]
  return chars.length <= TITLE_MAX ? chars.join("") : `${chars.slice(0, TITLE_MAX).join("")}…`
}

/** How many lines of detail follow the title, blank ones aside. */
export function bodyLines(text: string): number {
  const end = text.indexOf("\n")
  if (end < 0) return 0
  return text
    .slice(end + 1)
    .split("\n")
    .filter((line) => line.trim() !== "").length
}

/** The title with ` (+N lines)` when the memory holds more than it. */
export function listed(text: string): string {
  const more = bodyLines(text)
  return more === 0 ? titleOf(text) : `${titleOf(text)} (+${more} ${more === 1 ? "line" : "lines"})`
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]/u
const WORD = /[\p{L}\p{N}]/u
const JOINER = /[_.+#-]/

/**
 * What a search looks for: each word as written, and every two neighbouring characters of Chinese,
 * Japanese or Korean, whose words run together. Lowercased, without repeats.
 */
export function searchTerms(query: string): string[] {
  const terms = new Set<string>()
  let word = ""
  let run: string[] = []
  const endWord = () => {
    const trimmed = word.replace(/[_.-]+$/, "")
    if ([...trimmed].length >= 2) terms.add(trimmed)
    word = ""
  }
  const endRun = () => {
    if (run.length === 1) terms.add(run[0]!)
    for (let i = 0; i + 2 <= run.length; i++) terms.add(run[i]! + run[i + 1]!)
    run = []
  }
  for (const char of query.toLowerCase()) {
    if (CJK.test(char)) {
      endWord()
      run.push(char)
    } else if (WORD.test(char) || (word !== "" && JOINER.test(char))) {
      endRun()
      word += char
    } else {
      endWord()
      endRun()
    }
  }
  endWord()
  endRun()
  // Nothing a word or a pair could be made of, a single letter say: look for it as it is written.
  if (terms.size === 0)
    for (const piece of query.toLowerCase().split(/\s+/)) if (piece !== "") terms.add(piece)
  return [...terms].slice(0, 64)
}

/**
 * Whether lowercased text holds a search term. A short word is found by chance inside others (`ui` in
 * `build`, `port` in `support`), so one of up to four characters must begin a word, and one of up to two
 * must be the whole of it. Longer ones, and Chinese, Japanese or Korean, are found anywhere.
 */
export function termMatcher(term: string): (text: string) => boolean {
  if (term.length > 4 || CJK.test(term)) return (text) => text.includes(term)
  const inWord = (char: string | undefined) => char !== undefined && WORD.test(char) && !CJK.test(char)
  return (text) => {
    for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + 1))
      if (!inWord(text[at - 1]) && (term.length > 2 || !inWord(text[at + term.length]))) return true
    return false
  }
}
