// Sammelt alle Meldungen, die der Server an Clients ausliefert — für den
// Vollständigkeitstest der Übersetzungen (tests/i18nMessages.test.ts).
//
// Erfasst werden die Stellen, an denen ein deutscher Meldungstext (zugleich
// Übersetzungsschlüssel, lib/i18n.ts) in die Auslieferung geht:
//   new ApiError(status, code, TEXT, …)   errorBody(req, code, TEXT, …)
//   fail(status, code, TEXT, …)            error(code, TEXT, …)  (WebSockets)
//   sendError(TEXT, …)   msg(TEXT, …)   tr(TEXT, …)
//   eigene Zod-Meldungen (.min(n, TEXT), { message: TEXT } …)
//   Ergebnisobjekte { ok: false, error: TEXT }
// Auch Literale in Verzweigungen (`a ?? TEXT`, `cond ? TEXT : TEXT`) zählen.
// Ein Template-String MIT Einsetzung an so einer Stelle ist ein Fehler: Er
// ließe sich nicht nachschlagen — Werte gehören als {name} + params dazu.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export interface MessageId {
  text: string;
  at: string;
}

/** Nur Maschine-zu-Maschine (Föderation, Runner, Start-Validierung) — keine Nutzer-Meldungen */
const MACHINE_ONLY = [
  'routes/activitypub.ts',
  'routes/runner.ts',
  'routes/wellKnownAndroid.ts',
  'env.ts',
];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

export function collectMessageIds(roots: string[]): {
  ids: MessageId[];
  dynamic: MessageId[];
} {
  const ids: MessageId[] = [];
  const dynamic: MessageId[] = [];
  const files = roots
    .flatMap(walk)
    .filter((f) => f.endsWith('.ts') && !f.includes(`${path.sep}i18n${path.sep}`))
    .filter((f) => !MACHINE_ONLY.some((m) => f.endsWith(m)));

  for (const file of files) {
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const where = (node: ts.Node) =>
      `${path.basename(file)}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;

    // Literale einer Meldungsposition (auch in ?:, ??, ||)
    const take = (node: ts.Node | undefined) => {
      if (!node) return;
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        if (/[A-Za-zÄÖÜäöüß]{2,}/.test(node.text)) ids.push({ text: node.text, at: where(node) });
        return;
      }
      if (ts.isTemplateExpression(node)) {
        dynamic.push({ text: node.getText(sf), at: where(node) });
        return;
      }
      if (ts.isConditionalExpression(node)) {
        take(node.whenTrue);
        take(node.whenFalse);
        return;
      }
      if (ts.isBinaryExpression(node)) {
        take(node.left);
        take(node.right);
        return;
      }
      if (ts.isParenthesizedExpression(node)) take(node.expression);
    };

    const visit = (node: ts.Node) => {
      if (ts.isNewExpression(node) && node.expression.getText(sf) === 'ApiError') {
        take(node.arguments?.[2]);
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(sf);
        const args = node.arguments;
        if (callee === 'errorBody' || callee === 'fail') take(args[2]);
        if (callee === 'error' && args.length >= 2) take(args[1]);
        if (callee === 'sendError' || callee === 'msg' || callee === 'tr') take(args[0]);
        if (ts.isPropertyAccessExpression(node.expression)) {
          const method = node.expression.name.getText(sf);
          if (
            ['min', 'max', 'length', 'regex', 'refine', 'email', 'url', 'nonempty'].includes(method)
          ) {
            for (const arg of args) {
              if (ts.isStringLiteral(arg)) take(arg);
              if (ts.isObjectLiteralExpression(arg)) {
                for (const prop of arg.properties) {
                  if (
                    ts.isPropertyAssignment(prop) &&
                    ['message', 'error'].includes(prop.name.getText(sf))
                  ) {
                    take(prop.initializer);
                  }
                }
              }
            }
          }
        }
      }
      // { ok: false, error: TEXT }
      if (
        ts.isObjectLiteralExpression(node) &&
        node.properties.some(
          (p) =>
            ts.isPropertyAssignment(p) &&
            p.name.getText(sf) === 'ok' &&
            p.initializer.getText(sf) === 'false',
        )
      ) {
        for (const prop of node.properties) {
          if (ts.isPropertyAssignment(prop) && prop.name.getText(sf) === 'error') {
            take(prop.initializer);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { ids, dynamic };
}

/** {platzhalter} eines Textes, sortiert */
export function placeholders(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
}
