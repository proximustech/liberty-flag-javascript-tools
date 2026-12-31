// JavaScript client for the Liberty Flag HTTP API.
//
// The functional tests use this client to exercise the HTTP contract:
//   - POST <endpoint>/get-flags-config
//   - headers Content-Type, X-Access-Token, X-Context-Key
//   - body {} or { "data-pulse": { client_id, data_map } }
//   - 60 second (configurable) local cache
//   - string/numeric/boolean and conditioned boolean engine evaluation
//
// Keep the behaviour in this file aligned with the real SDK and API contract.
// It is not a production SDK; it is a test double that fails loudly when the
// API contract changes.

import {
  API_URL,
  CLIENT_ID,
  CONTEXT_KEY,
  READ_ACCESS_TOKEN,
} from "./config.js";

const INT_MIN = -2147483648;
const INT_MAX = 2147483647;

function setOwnProperty(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function parseInteger(value, trimInput) {
  const raw = value === null || value === undefined ? null : String(value);
  const text = raw === null ? null : trimInput ? raw.trim() : raw;

  if (text === null || !/^[+-]?[0-9]+$/.test(text)) {
    // Keep the legacy message text: it is surfaced in client error logs.
    throw new RangeError(
      `NumberFormatException: For input string: "${String(value)}"`,
    );
  }

  const parsed = Number.parseInt(text, 10);
  if (!Number.isFinite(parsed) || parsed < INT_MIN || parsed > INT_MAX) {
    throw new RangeError(
      `NumberFormatException: For input string: "${String(value)}"`,
    );
  }

  return parsed === 0 ? 0 : parsed;
}

function getParameter(parameters, key) {
  if (parameters === null || parameters === undefined) {
    throw new TypeError(`Cannot read properties of null (reading '${key}')`);
  }
  if (!Object.hasOwn(parameters, key)) {
    return null;
  }
  return parameters[key] ?? null;
}

function requireParameterString(parameters, key) {
  const value = getParameter(parameters, key);
  if (value === null || value === undefined) {
    throw new TypeError("Cannot read properties of null (reading 'toString')");
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function getDataValue(data, key) {
  if (data === null || data === undefined) {
    throw new Error(`Missing data map key: ${key}`);
  }
  if (!Object.hasOwn(data, key)) {
    return null;
  }
  return data[key] ?? null;
}

function getDataString(data, key) {
  const value = getDataValue(data, key);
  if (value === null) {
    throw new Error(`Missing data map key: ${key}`);
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function splitPipe(value) {
  if (value === null || value === undefined) {
    throw new TypeError("Cannot read properties of null (reading 'split')");
  }
  const text = String(value);
  if (text.length === 0) {
    return [""];
  }
  const parts = text.split("|");
  while (parts.length > 0 && parts[parts.length - 1] === "") {
    parts.pop();
  }
  return parts;
}

function conditionString(value, fieldName) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new TypeError(`ClassCastException: ${fieldName} is not a String`);
  }
  return value;
}

function applyCondition(condition, data, previousValue) {
  const firstParameter = conditionString(
    condition.first_parameter,
    "first_parameter",
  );
  const secondParameter = conditionString(
    condition.second_parameter,
    "second_parameter",
  );
  const operator = conditionString(
    condition.operator_parameter,
    "operator_parameter",
  );

  if (operator === null) {
    throw new TypeError("Cannot read properties of null (reading 'equals')");
  }

  // Unknown operators leave the previous result unchanged.
  let conditionFulfilled = previousValue;

  if (operator === "equal") {
    conditionFulfilled =
      getDataString(data, firstParameter) === secondParameter;
  } else if (operator === "different") {
    conditionFulfilled =
      getDataString(data, firstParameter) !== secondParameter;
  } else if (operator === "greater_than") {
    conditionFulfilled =
      parseInteger(getDataString(data, firstParameter), false) >
      parseInteger(secondParameter, false);
  } else if (operator === "less_than") {
    conditionFulfilled =
      parseInteger(getDataString(data, firstParameter), false) <
      parseInteger(secondParameter, false);
  } else if (operator === "is_in") {
    conditionFulfilled = splitPipe(secondParameter).includes(
      getDataValue(data, firstParameter),
    );
  }

  return conditionFulfilled;
}

function getConditions(parameters) {
  const conditions = getParameter(parameters, "conditions");
  if (conditions === null) {
    throw new TypeError("Cannot read properties of null (reading 'iterator')");
  }
  if (!Array.isArray(conditions)) {
    throw new TypeError("Flag conditions are not an array");
  }
  return conditions;
}

export const EngineString = {
  getValue(parameters) {
    return requireParameterString(parameters, "value").trim();
  },
};

export const EngineNumeric = {
  getValue(parameters) {
    return parseInteger(requireParameterString(parameters, "value"), true);
  },
};

export const EngineBoolean = {
  getValue(parameters) {
    return requireParameterString(parameters, "value").trim() === "true";
  },
};

export const EngineBooleanConditionedTrue = {
  getValue(parameters, data) {
    const conditions = getConditions(parameters);
    let conditionFulfilled = false;

    for (const condition of conditions) {
      conditionFulfilled = applyCondition(condition, data, conditionFulfilled);
      if (!conditionFulfilled) {
        break;
      }
    }

    return conditionFulfilled;
  },
};

export const EngineBooleanConditionedFalse = {
  getValue(parameters, data) {
    const conditions = getConditions(parameters);
    let conditionFulfilled = false;

    for (const condition of conditions) {
      conditionFulfilled = applyCondition(condition, data, conditionFulfilled);
      if (!conditionFulfilled) {
        break;
      }
    }

    return !conditionFulfilled;
  },
};

export const EngineBooleanConditionedOrTrue = {
  getValue(parameters, data) {
    const conditions = getConditions(parameters);
    let conditionFulfilled = false;

    for (const condition of conditions) {
      conditionFulfilled = applyCondition(condition, data, conditionFulfilled);
      if (conditionFulfilled) {
        break;
      }
    }

    return conditionFulfilled;
  },
};

export const EngineBooleanConditionedOrFalse = {
  getValue(parameters, data) {
    const conditions = getConditions(parameters);
    let conditionFulfilled = false;

    for (const condition of conditions) {
      conditionFulfilled = applyCondition(condition, data, conditionFulfilled);
      if (conditionFulfilled) {
        break;
      }
    }

    return !conditionFulfilled;
  },
};

export class LibertyClient {
  constructor(options, ...positionalArgs) {
    const isPositional =
      positionalArgs.length > 0 && typeof positionalArgs[0] === "string";

    const settings = isPositional
      ? {
          // (logger, clientId, endpointUrl, accessToken, contextKey,
          //  cacheSecondsTimeout, verboseErrorLog, sendDataPulse, defaultFlagsValues)
          clientId: positionalArgs[0],
          endpointUrl: positionalArgs[1],
          accessToken: positionalArgs[2],
          contextKey: positionalArgs[3],
          cacheSecondsTimeout: positionalArgs[4],
          verboseErrorLog: positionalArgs[5],
          sendDataPulse: positionalArgs[6],
          defaultFlagsValues: positionalArgs[7],
        }
      : options || {};

    this.clientId = settings.clientId ?? CLIENT_ID;
    this.endpointUrl = String(settings.endpointUrl ?? API_URL);
    this.accessToken = settings.accessToken ?? READ_ACCESS_TOKEN;
    this.contextKey = settings.contextKey ?? CONTEXT_KEY;
    this.cacheSecondsTimeout =
      settings.cacheSecondsTimeout === undefined
        ? 60
        : settings.cacheSecondsTimeout;
    this.verboseErrorLog = Boolean(settings.verboseErrorLog);
    this.sendDataPulse = Boolean(settings.sendDataPulse);
    this.defaultFlagsValues = settings.defaultFlagsValues ?? {};
    this.flagsValuesCache = {};
    this.data = {};
    this.cacheTimeStamp = 0;

    // Observability used by the tests.
    this.requestCount = 0;
    this.lastRequestUrl = "";
    this.lastRequestBody = null;
    this.lastAccessToken = null;
    this.lastContextKey = null;
    this.lastResponse = null;

    this.ready = this.updateCache();
  }

  async getStringFlagValue(flagName, defaultValueBackup) {
    await this.ready;
    await this.updateCache();

    let resultValue = Object.hasOwn(this.defaultFlagsValues, flagName)
      ? (this.defaultFlagsValues[flagName] ?? null)
      : null;
    if (resultValue === null) {
      this.logWarn(
        `Default Value NOT set for Flag (${flagName}): . Registering default value from dafaultValueBackup.`,
      );
      setOwnProperty(this.defaultFlagsValues, flagName, defaultValueBackup);
      resultValue = defaultValueBackup;
    }

    try {
      const flagConfigurationString = Object.hasOwn(
        this.flagsValuesCache,
        flagName,
      )
        ? (this.flagsValuesCache[flagName] ?? null)
        : null;
      if (flagConfigurationString !== null) {
        const flagConfiguration =
          typeof flagConfigurationString === "string"
            ? JSON.parse(flagConfigurationString)
            : flagConfigurationString;
        const engine = String(flagConfiguration?.engine);
        const engineParameters = flagConfiguration?.parameters ?? null;
        if (engine === "string") {
          resultValue = EngineString.getValue(engineParameters);
        } else {
          this.logError(
            `getStringFlagValue() Flag (${flagName}) engine type MISMATCH`,
          );
        }
      } else {
        this.logWarn(
          `getStringFlagValue() Flag (${flagName}) Remote Configuration NOT found `,
        );
      }
    } catch (error) {
      if (error instanceof SyntaxError) {
        this.logError(
          `getStringFlagValue() ParseException for Flag (${flagName}): ${error.message}`,
        );
      } else {
        this.logError(
          `getStringFlagValue() GeneralException for Flag (${flagName}): ${error.message}`,
        );
      }
      this.logStackTrace(error);
    }

    return resultValue;
  }

  async getIntegerFlagValue(flagName, defaultValueBackup) {
    await this.ready;
    await this.updateCache();

    let defaultValue = Object.hasOwn(this.defaultFlagsValues, flagName)
      ? (this.defaultFlagsValues[flagName] ?? null)
      : null;
    if (defaultValue === null) {
      this.logWarn(
        `Default Value NOT set for Flag (${flagName}): Registering default value from dafaultValueBackup.`,
      );
      setOwnProperty(
        this.defaultFlagsValues,
        flagName,
        String(defaultValueBackup),
      );
      defaultValue = String(defaultValueBackup);
    }

    let resultValue = null;
    try {
      resultValue = parseInteger(defaultValue, false);
    } catch (error) {
      if (!(error instanceof RangeError)) {
        throw error;
      }
      this.logError(
        `Using getIntegerFlagValue('${flagName}') to read a none Integer default flag value. Registering default value from dafaultValueBackup.`,
      );
      setOwnProperty(
        this.defaultFlagsValues,
        flagName,
        String(defaultValueBackup),
      );
      resultValue = defaultValueBackup;
    }

    try {
      const flagConfigurationString = Object.hasOwn(
        this.flagsValuesCache,
        flagName,
      )
        ? (this.flagsValuesCache[flagName] ?? null)
        : null;
      if (flagConfigurationString !== null) {
        const flagConfiguration =
          typeof flagConfigurationString === "string"
            ? JSON.parse(flagConfigurationString)
            : flagConfigurationString;
        const engine = String(flagConfiguration?.engine);
        const engineParameters = flagConfiguration?.parameters ?? null;
        if (engine === "numeric") {
          resultValue = EngineNumeric.getValue(engineParameters);
        } else {
          this.logError(
            `getIntegerFlagValue() Flag (${flagName}) engine type MISMATCH`,
          );
        }
      } else {
        this.logWarn(
          `getIntegerFlagValue() Flag (${flagName}) Remote Configuration NOT found `,
        );
      }
    } catch (error) {
      if (error instanceof SyntaxError) {
        this.logError(
          `getIntegerFlagValue() ParseException with Flag (${flagName}): ${error.message}`,
        );
      } else {
        this.logError(
          `getIntegerFlagValue() GeneralException with Flag (${flagName}): ${error.message}`,
        );
      }
      this.logStackTrace(error);
    }

    return resultValue;
  }

  async booleanFlagIsTrue(flagName, defaultValueBackup, data) {
    const evaluationData = data === undefined ? {} : data;
    this.data = evaluationData;
    await this.ready;
    await this.updateCache();

    let defaultValue = Object.hasOwn(this.defaultFlagsValues, flagName)
      ? (this.defaultFlagsValues[flagName] ?? null)
      : null;
    if (defaultValue === null) {
      this.logWarn(
        `Default Value NOT set for Flag (${flagName}): Registering default value from dafaultValueBackup.`,
      );
      setOwnProperty(
        this.defaultFlagsValues,
        flagName,
        String(defaultValueBackup),
      );
      defaultValue = String(defaultValueBackup);
    }

    let resultValue = false;
    if (defaultValue === "1") {
      resultValue = true;
    } else if (defaultValue !== "0") {
      this.logError(
        `Using booleanFlagIsTrue('${flagName}') to read a none 1 or 0 default flag value. Registering default value from dafaultValueBackup.`,
      );
      setOwnProperty(
        this.defaultFlagsValues,
        flagName,
        String(defaultValueBackup),
      );
      if (defaultValueBackup === 1) {
        resultValue = true;
      }
    }

    try {
      const flagConfigurationString = Object.hasOwn(
        this.flagsValuesCache,
        flagName,
      )
        ? (this.flagsValuesCache[flagName] ?? null)
        : null;
      if (flagConfigurationString !== null) {
        const flagConfiguration =
          typeof flagConfigurationString === "string"
            ? JSON.parse(flagConfigurationString)
            : flagConfigurationString;
        const engine = String(flagConfiguration?.engine);
        const engineParameters = flagConfiguration?.parameters ?? null;
        if (engine === "boolean") {
          resultValue = EngineBoolean.getValue(engineParameters);
        } else if (engine === "boolean_conditioned_true") {
          resultValue = EngineBooleanConditionedTrue.getValue(
            engineParameters,
            evaluationData,
          );
        } else if (engine === "boolean_conditioned_false") {
          resultValue = EngineBooleanConditionedFalse.getValue(
            engineParameters,
            evaluationData,
          );
        } else if (engine === "boolean_conditionedor_true") {
          resultValue = EngineBooleanConditionedOrTrue.getValue(
            engineParameters,
            evaluationData,
          );
        } else if (engine === "boolean_conditionedor_false") {
          resultValue = EngineBooleanConditionedOrFalse.getValue(
            engineParameters,
            evaluationData,
          );
        } else {
          this.logError(
            `booleanFlagIsTrue() Flag (${flagName}) engine type MISMATCH`,
          );
        }
      } else {
        this.logWarn(
          `booleanFlagIsTrue() Flag (${flagName}) Remote Configuration NOT found `,
        );
      }
    } catch (error) {
      if (error instanceof SyntaxError) {
        this.logError(
          `booleanFlagIsTrue() ParseException with Flag (${flagName}): ${error.message}`,
        );
      } else {
        this.logError(
          `booleanFlagIsTrue() GeneralException with Flag (${flagName}): ${error.message}`,
        );
      }
      this.logStackTrace(error);
    }

    return resultValue;
  }

  async updateCache() {
    const currentTimeStamp = Math.floor(Date.now() / 1000);

    if (currentTimeStamp - this.cacheTimeStamp > this.cacheSecondsTimeout) {
      this.cacheTimeStamp = currentTimeStamp;

      try {
        const jsonDataPulse = {
          client_id: this.clientId,
          data_map: Object.fromEntries(Object.entries(this.data)),
        };
        this.data = {};

        const jsonBody = this.sendDataPulse
          ? { "data-pulse": jsonDataPulse }
          : {};

        const httpResult = await this.executePost(
          `${this.endpointUrl}/get-flags-config`,
          JSON.stringify(jsonBody),
        );

        if (httpResult !== null) {
          const apiResponse = JSON.parse(httpResult);
          const flagsList = apiResponse.flags;

          for (const flagValuePair of flagsList) {
            const flagName = flagValuePair.name;
            const configuration = flagValuePair.configuration;
            if (configuration === null || configuration === undefined) {
              throw new TypeError(
                "Cannot read properties of null (reading 'toString')",
              );
            }
            const flagConfiguration =
              typeof configuration === "object"
                ? JSON.stringify(configuration)
                : String(configuration);
            if (Object.hasOwn(this.defaultFlagsValues, flagName)) {
              setOwnProperty(
                this.flagsValuesCache,
                flagName,
                flagConfiguration,
              );
            }
          }
        }
      } catch (error) {
        if (error instanceof SyntaxError) {
          this.logError(`updateCache() ParseException: ${error.message}`);
        } else {
          this.logWarn(`updateCache(): GeneralException: ${error.message}`);
        }
        this.logStackTrace(error);
      }
    }
  }

  async executePost(targetURL, body) {
    try {
      const response = await fetch(targetURL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Access-Token": this.accessToken,
          "X-Context-Key": this.contextKey,
        },
        body,
      });
      const responseBody = await response.text();

      this.requestCount += 1;
      this.lastRequestUrl = targetURL;
      this.lastRequestBody = body;
      this.lastAccessToken = this.accessToken;
      this.lastContextKey = this.contextKey;
      this.lastResponse = { status: response.status, body: responseBody };

      // Non-2xx responses are treated as failures, so defaults are used.
      if (response.status < 200 || response.status >= 300) {
        this.logError(
          `executePost() GeneralException to ${targetURL}): HTTP status ${response.status}`,
        );
        return null;
      }

      return responseBody;
    } catch (error) {
      this.logError(
        `executePost() GeneralException to ${targetURL}): ${error.message}`,
      );
      return null;
    }
  }

  logStackTrace(error) {
    if (this.verboseErrorLog && error?.stack) {
      console.error(error.stack);
    }
  }

  logWarn(message) {
    console.warn(`[LibertyClient] ${message}`);
  }

  logError(message) {
    console.error(`[LibertyClient] ${message}`);
  }
}
