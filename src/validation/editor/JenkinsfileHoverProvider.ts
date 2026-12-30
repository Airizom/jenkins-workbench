import * as vscode from "vscode";

/** Runs hover providers in parallel and merges the hovers that contain the position, in order. */
export class JenkinsfileHoverProvider implements vscode.HoverProvider {
  /** In merge order; another composite may extend this list to share the same instances. */
  constructor(readonly providers: readonly vscode.HoverProvider[]) {}

  async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken
  ): Promise<vscode.Hover | undefined> {
    const hovers = await Promise.all(
      this.providers.map((provider) => provider.provideHover(document, position, token))
    );

    return mergeHovers(position, hovers);
  }
}

function mergeHovers(
  position: vscode.Position,
  hovers: ReadonlyArray<vscode.Hover | null | undefined>
): vscode.Hover | undefined {
  const matching = collectMatchingHovers(hovers, position);
  if (matching.length === 0) {
    return undefined;
  }
  if (matching.length === 1) {
    return matching[0];
  }

  const contents = matching.flatMap((hover, index) => {
    const entries = normalizeHoverContents(hover.contents);
    if (index === 0 || entries.length === 0) {
      return entries;
    }
    return [new vscode.MarkdownString("---"), ...entries];
  });

  return new vscode.Hover(contents, mergeHoverRange(matching));
}

function collectMatchingHovers(
  hovers: ReadonlyArray<vscode.Hover | null | undefined>,
  position: vscode.Position
): vscode.Hover[] {
  return hovers.filter(
    (hover): hover is vscode.Hover =>
      hover !== undefined && hover !== null && hoverMatches(hover, position)
  );
}

function hoverMatches(hover: vscode.Hover, position: vscode.Position): boolean {
  return !hover.range || hover.range.contains(position);
}

function mergeHoverRange(hovers: ReadonlyArray<vscode.Hover>): vscode.Range | undefined {
  return hovers.reduce<vscode.Range | undefined>((smallest, { range }) => {
    if (range && (!smallest || rangeSpan(range) < rangeSpan(smallest))) {
      return range;
    }
    return smallest;
  }, undefined);
}

function normalizeHoverContents(contents: vscode.Hover["contents"]): vscode.MarkdownString[] {
  const entries = Array.isArray(contents) ? contents : [contents];
  return entries.map((entry) => {
    if (entry instanceof vscode.MarkdownString) {
      return entry;
    }
    if (typeof entry === "string") {
      return new vscode.MarkdownString(entry);
    }
    const language = entry.language?.trim();
    const value = language ? `\`\`\`${language}\n${entry.value}\n\`\`\`` : `\`${entry.value}\``;
    return new vscode.MarkdownString(value);
  });
}

function rangeSpan(range: vscode.Range): number {
  return (
    (range.end.line - range.start.line) * 1_000_000 + (range.end.character - range.start.character)
  );
}
