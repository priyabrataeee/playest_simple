/** The only step types the model may emit. Anything else is rejected. */
export const AI_STEP_TYPES = [
  'navigate', 'click', 'fill', 'select', 'check', 'press', 'hover', 'waitFor', 'waitMs',
  'assertVisible', 'assertNotVisible', 'assertText', 'assertUrl', 'assertCount', 'assertAttribute',
] as const;

export const TOOL_NAME = 'emit_tests';

export const TOOL_SCHEMA = {
  type: 'object',
  properties: {
    tests: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Short descriptive test name' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: [...AI_STEP_TYPES] },
                ref: { type: 'string', description: 'Element ref from the catalog, e.g. p0-l3' },
                url: { type: 'string', description: 'Same-origin path for navigate, e.g. /about' },
                value: { type: 'string' },
                key: { type: 'string' },
                expected: { type: 'string' },
                mode: { type: 'string', enum: ['equals', 'contains'] },
                attribute: { type: 'string' },
                count: { type: 'integer' },
                ms: { type: 'integer' },
              },
              required: ['type'],
            },
          },
        },
        required: ['name', 'steps'],
      },
    },
  },
  required: ['tests'],
};
