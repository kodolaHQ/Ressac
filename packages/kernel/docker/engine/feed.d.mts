// Types of the container's feed reader: the host imports the same parser for the built-in Flux widget.
export function parseFeed(xml: string): Array<{ title: string; url: string; date: string; summary: string }>;
