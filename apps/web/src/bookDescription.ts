/** Extract text in an inert template. Never mount catalogue HTML in the page. */
export function bookDescription(value?: string | null): string {
  if (!value) return "";
  if (!/<[a-z!/]|&(?:#\d+|#x[\da-f]+|[a-z]+);/i.test(value)) return value;
  const template = document.createElement("template");
  template.innerHTML = value;
  const fragment = template.content;
  fragment
    .querySelectorAll("script,style,iframe,object,svg,noscript,title")
    .forEach((node) => node.remove());
  fragment.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
  fragment
    .querySelectorAll("p,div,li,blockquote,h1,h2,h3,h4,h5,h6")
    .forEach((node) => {
      node.before("\n");
      node.after("\n");
    });
  return (fragment.textContent ?? "")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n[ \n]*/g, "\n")
    .trim();
}
