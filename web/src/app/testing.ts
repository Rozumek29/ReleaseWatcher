/** Text of an element as the browser shows it in normal flow: whitespace runs collapsed, trimmed. */
export const visibleText = (element: Element | null | undefined): string =>
  (element?.textContent ?? '').replace(/\s+/g, ' ').trim();

/** Test helper: lets pending promise chains (firstValueFrom/Promise.all) resolve, then renders. */
export async function settle(fixture: {
  whenStable(): Promise<unknown>;
  detectChanges(): void;
}): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  fixture.detectChanges();
}
