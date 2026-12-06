/* Generated from packages/shared/src/domain/native.ts. Keep the schema parity test passing. */
export const nativeBuildSchema = {
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "properties": {
    "cwd": {
      "type": "string",
      "maxLength": 400
    },
    "project": {
      "type": "string",
      "maxLength": 400
    },
    "scheme": {
      "type": "string",
      "maxLength": 120
    },
    "platform": {
      "type": "string",
      "enum": [
        "ios",
        "macos",
        "android"
      ]
    },
    "device": {
      "type": "string",
      "maxLength": 64
    },
    "configuration": {
      "type": "string",
      "maxLength": 80
    }
  },
  "additionalProperties": false
};
export const simulatorSchema = {
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "properties": {
    "platform": {
      "type": "string",
      "enum": [
        "ios",
        "macos",
        "android"
      ]
    },
    "action": {
      "type": "string",
      "enum": [
        "screenshot",
        "describe",
        "tap",
        "swipe",
        "type",
        "button",
        "logs",
        "boot",
        "terminate",
        "launch",
        "stream"
      ]
    },
    "device": {
      "type": "string",
      "maxLength": 64
    },
    "id": {
      "type": "string",
      "maxLength": 200
    },
    "label": {
      "type": "string",
      "maxLength": 200
    },
    "x": {
      "type": "number",
      "minimum": 0,
      "maximum": 10000
    },
    "y": {
      "type": "number",
      "minimum": 0,
      "maximum": 10000
    },
    "toX": {
      "type": "number",
      "minimum": 0,
      "maximum": 10000
    },
    "toY": {
      "type": "number",
      "minimum": 0,
      "maximum": 10000
    },
    "duration": {
      "type": "number",
      "minimum": 0.1,
      "maximum": 10
    },
    "text": {
      "type": "string",
      "maxLength": 5000
    },
    "button": {
      "type": "string",
      "enum": [
        "home",
        "lock",
        "side-button",
        "back"
      ]
    },
    "bundleId": {
      "type": "string",
      "maxLength": 200,
      "pattern": "^[A-Za-z0-9.-]+$"
    }
  },
  "required": [
    "action"
  ],
  "additionalProperties": false
};

/* Generated from packages/shared/src/domain/secret-questions.ts. */
export const requestSecretSchema = {
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "properties": {
    "name": {
      "type": "string",
      "pattern": "^[A-Z_][A-Z0-9_]{0,127}$"
    },
    "delivery": {
      "type": "object",
      "properties": {
        "repo": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "pattern": "^[a-zA-Z0-9_.-]+$"
        },
        "path": {
          "type": "string",
          "minLength": 1,
          "maxLength": 1000
        }
      },
      "required": [
        "path"
      ],
      "additionalProperties": false
    },
    "why": {
      "type": "string",
      "minLength": 1,
      "maxLength": 1000
    },
    "hosts": {
      "maxItems": 20,
      "type": "array",
      "items": {
        "type": "string",
        "maxLength": 253,
        "pattern": "^(?:\\*\\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$"
      }
    },
    "optional": {
      "type": "boolean"
    },
    "foundIn": {
      "maxItems": 100,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "path": {
            "type": "string",
            "minLength": 1,
            "maxLength": 1000
          },
          "line": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991
          },
          "kind": {
            "type": "string",
            "maxLength": 80
          }
        },
        "required": [
          "path"
        ],
        "additionalProperties": false
      }
    },
    "mode": {
      "type": "string",
      "enum": [
        "brokered",
        "app"
      ]
    },
    "reason": {
      "type": "string",
      "maxLength": 1000
    }
  },
  "required": [
    "name",
    "why"
  ],
  "additionalProperties": false
};
export const requestSecretsSchema = {
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "properties": {
    "secrets": {
      "default": [],
      "maxItems": 100,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "name": {
            "type": "string",
            "pattern": "^[A-Z_][A-Z0-9_]{0,127}$"
          },
          "delivery": {
            "type": "object",
            "properties": {
              "repo": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "pattern": "^[a-zA-Z0-9_.-]+$"
              },
              "path": {
                "type": "string",
                "minLength": 1,
                "maxLength": 1000
              }
            },
            "required": [
              "path"
            ],
            "additionalProperties": false
          },
          "why": {
            "type": "string",
            "minLength": 1,
            "maxLength": 1000
          },
          "hosts": {
            "maxItems": 20,
            "type": "array",
            "items": {
              "type": "string",
              "maxLength": 253,
              "pattern": "^(?:\\*\\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$"
            }
          },
          "optional": {
            "type": "boolean"
          },
          "foundIn": {
            "maxItems": 100,
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "path": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 1000
                },
                "line": {
                  "type": "integer",
                  "exclusiveMinimum": 0,
                  "maximum": 9007199254740991
                },
                "kind": {
                  "type": "string",
                  "maxLength": 80
                }
              },
              "required": [
                "path"
              ],
              "additionalProperties": false
            }
          },
          "mode": {
            "type": "string",
            "enum": [
              "brokered",
              "app"
            ]
          },
          "reason": {
            "type": "string",
            "maxLength": 1000
          }
        },
        "required": [
          "name",
          "why"
        ],
        "additionalProperties": false
      }
    },
    "network": {
      "maxItems": 100,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "host": {
            "type": "string",
            "maxLength": 253
          },
          "why": {
            "type": "string",
            "minLength": 1,
            "maxLength": 1000
          },
          "foundIn": {
            "maxItems": 100,
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "path": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 1000
                },
                "line": {
                  "type": "integer",
                  "exclusiveMinimum": 0,
                  "maximum": 9007199254740991
                },
                "kind": {
                  "type": "string",
                  "maxLength": 80
                }
              },
              "required": [
                "path"
              ],
              "additionalProperties": false
            }
          }
        },
        "required": [
          "host",
          "why"
        ],
        "additionalProperties": false
      }
    }
  },
  "required": [
    "secrets"
  ],
  "additionalProperties": false
};
