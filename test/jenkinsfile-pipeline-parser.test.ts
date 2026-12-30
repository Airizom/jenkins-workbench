import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  findPipelineBlock,
  hasTopLevelSection,
  resolveInsertLocation
} from "../src/validation/editor/JenkinsfilePipelineParser";

function createDocument(text: string): Parameters<typeof findPipelineBlock>[0] {
  const lines = text.split(/\r?\n/);
  return {
    lineCount: lines.length,
    lineAt: (line: number) => ({ text: lines[line] })
  } as Parameters<typeof findPipelineBlock>[0];
}

function parsePipeline(text: string): {
  document: Parameters<typeof findPipelineBlock>[0];
  context: NonNullable<ReturnType<typeof findPipelineBlock>>;
} {
  const document = createDocument(text);
  const context = findPipelineBlock(document);
  assert.ok(context);
  return { document, context };
}

describe("Jenkinsfile pipeline parser", () => {
  it("ignores commented braces around pipeline and agent headers", () => {
    const { document, context } = parsePipeline(
      "pipeline // {\n/* }\n*/ { // }\n  agent // {\n  /* }\n  */ { // }\n    label 'linux'\n  }\n}"
    );

    assert.equal(context.openLine, 2);
    assert.equal(context.openChar, 3);
    assert.equal(context.closeLine, 8);
    assert.equal(context.closeChar, 0);
    assert.deepEqual(resolveInsertLocation(document, context, "stages"), { line: 8, character: 0 });
  });

  it("ignores nested inline section tokens when checking top-level sections", () => {
    const { document, context } = parsePipeline(
      'pipeline { stages { stage("x") { steps { echo "agent" } } } }'
    );

    assert.equal(context.inline, true);
    assert.equal(hasTopLevelSection(document, context, "stages"), true);
    assert.equal(hasTopLevelSection(document, context, "agent"), false);
  });

  it("detects inline top-level sections outside comments and strings", () => {
    const commented = parsePipeline(
      'pipeline { stages { stage("x") { steps { echo "ok" } } } /* agent any */ }'
    );
    const topLevel = parsePipeline(
      'pipeline { stages { stage("x") { steps { echo "ok" } } } agent any }'
    );

    assert.equal(hasTopLevelSection(commented.document, commented.context, "agent"), false);
    assert.equal(hasTopLevelSection(topLevel.document, topLevel.context, "agent"), true);
  });

  it("uses consistent lexical rules for inline sections and closing braces", () => {
    const cases = [
      {
        name: "quoted line-comment markers and braces",
        text: 'pipeline { echo "https://jenkins.example/{job}" agent any }',
        inline: true,
        hasAgent: true
      },
      {
        name: "escaped quotes before braces",
        text: 'pipeline { echo "\\"}" agent any }',
        inline: true,
        hasAgent: true
      },
      {
        name: "block comments containing braces and line-comment markers",
        text: "pipeline { /* } // hidden */ agent any }",
        inline: true,
        hasAgent: true
      },
      {
        name: "nested braces",
        text: "pipeline { stages { stage('x') { } } agent any }",
        inline: true,
        hasAgent: true
      },
      {
        name: "tokens truncated by the closing brace",
        text: "pipeline { agen}t",
        inline: true,
        hasAgent: false
      },
      {
        name: "real line comments",
        text: "pipeline { // } agent any\n}",
        inline: false,
        hasAgent: false
      }
    ];

    for (const testCase of cases) {
      const { document, context } = parsePipeline(testCase.text);
      assert.equal(context.inline, testCase.inline, testCase.name);
      assert.equal(
        hasTopLevelSection(document, context, "agent"),
        testCase.hasAgent,
        testCase.name
      );
    }
  });

  describe("findPipelineBlock", () => {
    it("returns undefined when the document has no pipeline block", () => {
      assert.equal(findPipelineBlock(createDocument('node {\n  echo "hi"\n}')), undefined);
    });

    it("ignores pipeline keywords inside line comments", () => {
      assert.equal(findPipelineBlock(createDocument("// pipeline {\n// }")), undefined);

      const context = findPipelineBlock(createDocument("// pipeline {\npipeline {\n}"));
      assert.ok(context);
      assert.equal(context.openLine, 1);
      assert.equal(context.closeLine, 2);
    });

    it("targets the real pipeline after a commented-out block", () => {
      const document = createDocument("/*\npipeline {\n}\n*/\npipeline {\n  stages {}\n}");
      const context = findPipelineBlock(document);
      assert.ok(context);
      assert.equal(context.openLine, 4);
      assert.equal(context.closeLine, 6);
      assert.deepEqual(resolveInsertLocation(document, context, "agent"), {
        line: 5,
        character: 0
      });
    });

    it.each(["", "$/$$\n$$$/\n$/$\n"])(
      "targets the real pipeline after a dollar-slashy literal with escapes %j",
      (escapes) => {
        const literal = `def template = $/\n${escapes}pipeline {\n}\n/$\n`;
        const { document, context } = parsePipeline(`${literal}pipeline {\n  stages {}\n}`);
        const openLine = literal.split("\n").length - 1;
        assert.equal(context.openLine, openLine);
        assert.equal(context.closeLine, openLine + 2);
        assert.deepEqual(resolveInsertLocation(document, context, "agent"), {
          line: openLine + 1,
          character: 0
        });
        assert.equal(findPipelineBlock(createDocument(literal)), undefined);
      }
    );

    it("ignores pipeline headers and closing braces in comments and strings", () => {
      const document = createDocument(
        '"""\npipeline {\n}\n"""\npipeline {\n  /*\n}\n  */\n  echo "}"\n}'
      );
      const context = findPipelineBlock(document);
      assert.ok(context);
      assert.equal(context.openLine, 4);
      assert.equal(context.closeLine, 9);
      assert.equal(findPipelineBlock(createDocument("/*\npipeline {}\n*/")), undefined);
    });

    it("skips pipeline lines that neither open a brace nor stand alone", () => {
      const context = findPipelineBlock(createDocument("pipeline agent\npipeline {\n}"));
      assert.ok(context);
      assert.equal(context.openLine, 1);

      assert.equal(findPipelineBlock(createDocument("pipeline agent any")), undefined);
    });

    it("parses a multi-line pipeline block with indentation metadata", () => {
      const context = findPipelineBlock(createDocument("pipeline {\n  agent any\n}"));
      assert.ok(context);
      const { source, ...metadata } = context;
      assert.equal(source.lineAt(1), "  agent any");
      assert.deepEqual(metadata, {
        openLine: 0,
        openChar: 9,
        closeLine: 2,
        closeChar: 0,
        pipelineIndent: "",
        childIndent: "  ",
        indentUnit: "  ",
        inline: false
      });
    });

    it("derives the indent unit from indented pipeline bodies", () => {
      const context = findPipelineBlock(
        createDocument("  pipeline {\n      stages {\n      }\n  }")
      );
      assert.ok(context);
      assert.equal(context.pipelineIndent, "  ");
      assert.equal(context.childIndent, "      ");
      assert.equal(context.indentUnit, "    ");
      assert.equal(context.closeLine, 3);
    });

    it("ignores a differently indented comment when choosing child indentation", () => {
      const context = findPipelineBlock(
        createDocument("pipeline {\n    // note\n  agent any\n  stages {}\n}")
      );
      assert.ok(context);
      assert.equal(context.childIndent, "  ");
    });

    it("falls back to a two-space child indent when the body is empty or not indented", () => {
      const empty = findPipelineBlock(createDocument("pipeline {\n}"));
      assert.ok(empty);
      assert.equal(empty.childIndent, "  ");
      assert.equal(empty.indentUnit, "  ");

      const flat = findPipelineBlock(createDocument("pipeline {\nagent any\n}"));
      assert.ok(flat);
      assert.equal(flat.childIndent, "  ");
    });

    it("parses a bare pipeline keyword with the brace on the following line", () => {
      const context = findPipelineBlock(createDocument("pipeline\n{\n  agent any\n}"));
      assert.ok(context);
      assert.equal(context.openLine, 1);
      assert.equal(context.openChar, 0);
      assert.equal(context.closeLine, 3);
      assert.equal(context.inline, false);
    });

    it("allows blank lines between a bare pipeline keyword and its brace", () => {
      const context = findPipelineBlock(createDocument("pipeline\n\n{\n}"));
      assert.ok(context);
      assert.equal(context.openLine, 2);
      assert.equal(context.closeLine, 3);
    });

    it("returns undefined when a bare pipeline keyword is never followed by a brace", () => {
      assert.equal(findPipelineBlock(createDocument("pipeline\nagent any")), undefined);
      assert.equal(findPipelineBlock(createDocument("pipeline")), undefined);
    });

    it("returns undefined when the block is never closed", () => {
      assert.equal(findPipelineBlock(createDocument("pipeline {\n  agent any\n")), undefined);
      assert.equal(findPipelineBlock(createDocument("pipeline {\nagent {\n}\n")), undefined);
    });

    it("accepts a closing brace at a different indentation from the pipeline", () => {
      const { context } = parsePipeline("pipeline {\n  agent any\n  }");
      assert.equal(context.closeLine, 2);
      assert.equal(context.closeChar, 2);
    });

    it("resolves the inline closing brace across nested blocks", () => {
      const text = "pipeline { stages { } }";
      const context = findPipelineBlock(createDocument(text));
      assert.ok(context);
      assert.equal(context.inline, true);
      assert.equal(context.openChar, 9);
      assert.equal(context.closeChar, text.length - 1);
      assert.equal(context.childIndent, "  ");
    });

    it("ignores braces behind a trailing line comment when closing the block", () => {
      const context = findPipelineBlock(createDocument("pipeline { // start }\n}"));
      assert.ok(context);
      assert.equal(context.inline, false);
      assert.equal(context.closeLine, 1);
      assert.equal(context.closeChar, 0);
    });
  });

  describe("resolveInsertLocation", () => {
    it("keeps stages inside the pipeline when a header agent shares its closing line", () => {
      const { document, context } = parsePipeline("pipeline { agent {\nlabel 'linux'\n}}");
      assert.deepEqual(resolveInsertLocation(document, context, "stages"), {
        line: context.openLine,
        character: context.openChar + 1
      });
    });

    it("inserts at the start of an indented closing-brace line in an empty pipeline", () => {
      const { document, context } = parsePipeline("pipeline {\n  }");
      assert.deepEqual(resolveInsertLocation(document, context, "agent"), {
        line: context.closeLine,
        character: 0
      });
    });

    it("falls back to the pipeline closing brace after multiline comments", () => {
      const { document, context } = parsePipeline("pipeline { /* note\nend */ }");
      assert.deepEqual(resolveInsertLocation(document, context, "agent"), {
        line: context.closeLine,
        character: context.closeChar
      });
    });

    it.each([
      ["pipeline { agent {\nlabel 'linux'\n}\n}", 3],
      ["pipeline {\nagent {\nlabel 'linux'\n}\n}", 4],
      ["pipeline {\n  agent {\n  docker {\n  image 'node'\n  }\n  }\n}", 6],
      ["pipeline {\nagent\n{\nlabel 'linux'\n}\n}", 5],
      ["pipeline {\nagent { label 'linux' }\noptions {}\n}", 2],
      ['pipeline {\nagent {\n/*\n}\n*/\nlabel """\n}\n"""\n}\noptions {}\n}', 9]
    ])("places stages after the complete agent block in %j", (text, line) => {
      const { document, context } = parsePipeline(text);
      assert.equal(context.closeLine, text.split("\n").length - 1);
      assert.deepEqual(resolveInsertLocation(document, context, "stages"), {
        line,
        character: 0
      });
    });
  });

  it("ignores braces in strings, comments, and dollar-slashy literals across parser queries", () => {
    const text = [
      "/* pipeline {",
      "} */",
      "pipeline {",
      "  options { /* } */ }",
      '  environment { URL = "https://x/{y}" }',
      "  agent {",
      "    label $/{ /$",
      "    // }",
      "  }",
      "  post { always { echo '}' } }",
      "}"
    ].join("\n");
    const { document, context } = parsePipeline(text);

    assert.equal(context.openLine, 2);
    assert.equal(context.closeLine, 10);
    assert.equal(hasTopLevelSection(document, context, "agent"), true);
    assert.equal(hasTopLevelSection(document, context, "post"), true);
    assert.equal(hasTopLevelSection(document, context, "stages"), false);
    assert.equal(hasTopLevelSection(document, context, "label"), false);
    assert.deepEqual(resolveInsertLocation(document, context, "stages"), {
      line: 9,
      character: 0
    });
    assert.deepEqual(resolveInsertLocation(document, context, "agent"), {
      line: 3,
      character: 0
    });
  });

  describe("hasTopLevelSection", () => {
    it("finds a multiline section opened on the pipeline header", () => {
      const { document, context } = parsePipeline(
        "pipeline { stages {\n    stage('Build') {\n      agent any\n    }\n  }\n}"
      );

      assert.equal(hasTopLevelSection(document, context, "stages"), true);
      assert.equal(hasTopLevelSection(document, context, "agent"), false);
    });

    it("finds sections in multi-line pipeline blocks", () => {
      const { document, context } = parsePipeline(
        'pipeline {\n  agent any\n  stages {\n    stage("x") {\n    }\n  }\n}'
      );
      assert.equal(context.inline, false);
      assert.equal(hasTopLevelSection(document, context, "agent"), true);
      assert.equal(hasTopLevelSection(document, context, "stages"), true);
      assert.equal(hasTopLevelSection(document, context, "options"), false);
    });

    it("finds sections by nesting when comments and sections use different indentation", () => {
      const { document, context } = parsePipeline(
        "pipeline {\n    // note\n    options {}\n  agent any\n      stages {}\n}"
      );

      assert.equal(context.childIndent, "    ");
      assert.equal(hasTopLevelSection(document, context, "agent"), true);
      assert.equal(hasTopLevelSection(document, context, "stages"), true);
    });

    it("does not treat a nested section as top-level despite matching indentation", () => {
      const { document, context } = parsePipeline("pipeline {\n  stages {\n  agent any\n  }\n}");

      assert.equal(hasTopLevelSection(document, context, "stages"), true);
      assert.equal(hasTopLevelSection(document, context, "agent"), false);
    });

    it("ignores inline tokens inside double- and single-quoted strings", () => {
      const doubleQuoted = parsePipeline('pipeline { echo "\\"agent\\"" }');
      const singleQuoted = parsePipeline("pipeline { echo 'agent' }");

      assert.equal(hasTopLevelSection(doubleQuoted.document, doubleQuoted.context, "agent"), false);
      assert.equal(hasTopLevelSection(singleQuoted.document, singleQuoted.context, "agent"), false);
    });

    it("resumes scanning after block comments even when they contain braces", () => {
      const { document, context } = parsePipeline("pipeline { /* { */ agent any }");
      assert.equal(context.inline, true);
      assert.equal(hasTopLevelSection(document, context, "agent"), true);
    });

    it("does not match tokens that are part of a longer identifier", () => {
      const { document, context } = parsePipeline("pipeline { agents any }");
      assert.equal(hasTopLevelSection(document, context, "agent"), false);
    });
  });
});
