// Characters per token used to turn text sizes into token estimates. Exact counts come from the API, not from here.
export const CHARS_PER_TOKEN = 2.4;

export const tokensOf = (chars: number): number => Math.round(chars / CHARS_PER_TOKEN);
