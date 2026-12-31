// JavaScript mirror of net.proximustech.libertyflag.LibertyClient.
//
// The functional tests use this client to exercise the HTTP contract that the
// real Java SDK has with the Liberty Flag API:
//   - POST <endpoint>/get-flags-config
//   - headers Content-Type, X-Access-Token, X-Context-Key
//   - body {} or { "data-pulse": { client_id, data_map } }
//   - 60 second (configurable) local cache
//   - string/numeric/boolean and conditioned boolean engine evaluation
//
// Keep the behaviour in this file aligned with LibertyClient.java and the
// Engine*.java classes. It is not a production SDK; it is a test double that
// fails loudly when the API contract consumed by the real SDK changes.

import http from "k6/http";
import { API_URL, CLIENT_ID, CONTEXT_KEY, READ_ACCESS_TOKEN } from "./config.js";

const JAVA_INT_MIN = -2147483648;
const JAVA_INT_MAX = 2147483647;

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function setMapValue(map, key, value) {
  Object.defineProperty(map, key, {
    value: value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

// Matches Java's Character.isWhitespace (used by String.strip()).
function isJavaWhitespaceCode(code) {
  return (
    (code >= 0x09 && code <= 0x0d) ||
    (code >= 0x1c && code <= 0x20) ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x2006) ||
    (code >= 0x2008 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x205f ||
    code === 0x3000
  );
}

function strip(value) {
  const text = String(value);
  let start = 0;
  let end = text.length;

  while (start < end && isJavaWhitespaceCode(text.charCodeAt(start))) {
    start += 1;
  }
  while (end > start && isJavaWhitespaceCode(text.charCodeAt(end - 1))) {
    end -= 1;
  }

  return text.slice(start, end);
}

// Matches Java's Object.toString()/JSONObject.toString() as used by the SDK.
function javaToString(value) {
  if (value === null || value === undefined) {
    throw new Error("Cannot read properties of null (reading 'toString')");
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

function numberFormatException(value) {
  const error = new Error(
    'NumberFormatException: For input string: "' + String(value) + '"',
  );
  error.name = "NumberFormatException";
  return error;
}

function parseJavaInteger(value, stripWhitespace) {
  if (value === null || value === undefined) {
    throw numberFormatException(value);
  }

  let text = typeof value === "string" ? value : String(value);
  if (stripWhitespace) {
    text = strip(text);
  }

  if (!/^[+-]?[0-9]+$/.test(text)) {
    throw numberFormatException(value);
  }

  const parsed = Number(text);
  if (
    !Number.isFinite(parsed) ||
    parsed < JAVA_INT_MIN ||
    parsed > JAVA_INT_MAX
  ) {
    throw numberFormatException(value);
  }

  return parsed === 0 ? 0 : parsed;
}

function getParameter(parameters, key) {
  if (parameters === null || parameters === undefined) {
    throw new Error("Cannot read properties of null (reading '" + key + "')");
  }
  if (!hasOwn(parameters, key)) {
    return null;
  }
  const value = parameters[key];
  return value === undefined ? null : value;
}

function requireParameterString(parameters, key) {
  return javaToString(getParameter(parameters, key));
}

function parseFlagConfiguration(configuration) {
  if (typeof configuration === "string") {
    return JSON.parse(configuration);
  }
  return configuration;
}

function isParseException(error) {
  return Boolean(error) && error.name === "SyntaxError";
}

function getDataValue(data, firstParameter) {
  if (data === null || data === undefined) {
    throw new Error("Missing data map key: " + firstParameter);
  }
  if (!hasOwn(data, firstParameter)) {
    return null;
  }
  const value = data[firstParameter];
  return value === undefined ? null : value;
}

function getDataString(data, firstParameter) {
  const value = getDataValue(data, firstParameter);
  if (value === null) {
    throw new Error("Missing data map key: " + firstParameter);
  }
  return javaToString(value);
}

// Matches Java String.split("\\|") (trailing empty strings are removed).
function javaSplitPipe(value) {
  if (value === null || value === undefined) {
    throw new Error("Cannot read properties of null (reading 'split')");
  }
  const text = typeof value === "string" ? value : String(value);
  if (text.length === 0) {
    return [""];
  }
  const parts = text.split("|");
  while (parts.length > 0 && parts[parts.length - 1] === "") {
    parts.pop();
  }
  return parts;
}

function castConditionString(value, fieldName) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    const error = new Error(
      "ClassCastException: " + fieldName + " is not a String",
    );
    error.name = "ClassCastException";
    throw error;
  }
  return value;
}

// Applies one condition using the same branch structure as the Java engines.
// Unknown operators intentionally leave the previous result untouched, just
// like the if/else-if chain in the Java implementation.
function applyCondition(condition, data, previousValue) {
  const firstParameter = castConditionString(
    condition.first_parameter,
    "first_parameter",
  );
  const secondParameter = castConditionString(
    condition.second_parameter,
    "second_parameter",
  );
  const operator = castConditionString(
    condition.operator_parameter,
    "operator_parameter",
  );

  if (operator === null) {
    throw new Error("Cannot read properties of null (reading 'equals')");
  }

  let conditionFulfilled = previousValue;

  if (operator === "equal") {
    conditionFulfilled =
      getDataString(data, firstParameter) === secondParameter;
  } else if (operator === "different") {
    conditionFulfilled =
      getDataString(data, firstParameter) !== secondParameter;
  } else if (operator === "greater_than") {
    conditionFulfilled =
      parseJavaInteger(getDataString(data, firstParameter), false) >
      parseJavaInteger(secondParameter, false);
  } else if (operator === "less_than") {
    conditionFulfilled =
      parseJavaInteger(getDataString(data, firstParameter), false) <
      parseJavaInteger(secondParameter, false);
  } else if (operator === "is_in") {
    conditionFulfilled =
      javaSplitPipe(secondParameter).indexOf(
        getDataValue(data, firstParameter),
      ) !== -1;
  }

  return conditionFulfilled;
}

function getConditions(parameters) {
  const conditions = getParameter(parameters, "conditions");
  if (conditions === null) {
    throw new Error("Cannot read properties of null (reading 'iterator')");
  }
  if (!Array.isArray(conditions)) {
    throw new Error("Flag conditions are not an array");
  }
  return conditions;
}

function getDefaultFlagValue(defaultFlagsValues, flagName) {
  if (!hasOwn(defaultFlagsValues, flagName)) {
    return null;
  }
  const value = defaultFlagsValues[flagName];
  return value === undefined ? null : value;
}

function getCachedFlagConfiguration(flagsValuesCache, flagName) {
  if (!hasOwn(flagsValuesCache, flagName)) {
    return null;
  }
  const value = flagsValuesCache[flagName];
  return value === undefined ? null : value;
}

export const EngineString = {
  getValue(parameters) {
    return strip(requireParameterString(parameters, "value"));
  },
};

export const EngineNumeric = {
  getValue(parameters) {
    return parseJavaInteger(requireParameterString(parameters, "value"), true);
  },
};

export const EngineBoolean = {
  getValue(parameters) {
    return strip(requireParameterString(parameters, "value")) === "true";
  },
};

export const EngineBooleanConditionedTrue = {
  getValue(parameters, data) {
    const conditions = getConditions(parameters);
    let conditionFulfilled = false;

    for (let index = 0; index < conditions.length; index += 1) {
      conditionFulfilled = applyCondition(
        conditions[index],
        data,
        conditionFulfilled,
      );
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

    for (let index = 0; index < conditions.length; index += 1) {
      conditionFulfilled = applyCondition(
        conditions[index],
        data,
        conditionFulfilled,
      );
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

    for (let index = 0; index < conditions.length; index += 1) {
      conditionFulfilled = applyCondition(
        conditions[index],
        data,
        conditionFulfilled,
      );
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

    for (let index = 0; index < conditions.length; index += 1) {
      conditionFulfilled = applyCondition(
        conditions[index],
        data,
        conditionFulfilled,
      );
      if (conditionFulfilled) {
        break;
      }
    }

    return !conditionFulfilled;
  },
};

export class LibertyClient {
  constructor(options, ...positionalArgs) {
    let settings;

    // Also accept the positional constructor used by LibertyClient.java:
    // (logger, clientId, endpointUrl, accessToken, contextKey,
    //  cacheSecondsTimeout, verboseErrorLog, sendDataPulse, defaultFlagsValues)
    if (arguments.length >= 2 && typeof positionalArgs[0] === "string") {
      settings = {
        clientId: positionalArgs[0],
        endpointUrl: positionalArgs[1],
        accessToken: positionalArgs[2],
        contextKey: positionalArgs[3],
        cacheSecondsTimeout: positionalArgs[4],
        verboseErrorLog: positionalArgs[5],
        sendDataPulse: positionalArgs[6],
        defaultFlagsValues: positionalArgs[7],
      };
    } else {
      settings = options || {};
    }

    this.clientId =
      settings.clientId === undefined || settings.clientId === null
        ? CLIENT_ID
        : settings.clientId;
    this.endpointUrl = String(
      settings.endpointUrl === undefined || settings.endpointUrl === null
        ? API_URL
        : settings.endpointUrl,
    );
    this.accessToken =
      settings.accessToken === undefined || settings.accessToken === null
        ? READ_ACCESS_TOKEN
        : settings.accessToken;
    this.contextKey =
      settings.contextKey === undefined || settings.contextKey === null
        ? CONTEXT_KEY
        : settings.contextKey;
    this.cacheSecondsTimeout =
      settings.cacheSecondsTimeout === undefined
        ? 60
        : settings.cacheSecondsTimeout;
    this.verboseErrorLog = Boolean(settings.verboseErrorLog);
    this.sendDataPulse = Boolean(settings.sendDataPulse);
    this.defaultFlagsValues =
      settings.defaultFlagsValues === undefined ||
      settings.defaultFlagsValues === null
        ? {}
        : settings.defaultFlagsValues;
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

    if (Object.keys(this.flagsValuesCache).length === 0) {
      this.updateCache();
    }
  }

  getStringFlagValue(flagName, defaultValueBackup) {
    this.updateCache();

    let resultValue = getDefaultFlagValue(this.defaultFlagsValues, flagName);
    if (resultValue === null) {
      this.logWarn(
        "Default Value NOT set for Flag (" +
          flagName +
          "): . Registering default value from dafaultValueBackup.",
      );
      setMapValue(this.defaultFlagsValues, flagName, defaultValueBackup);
      resultValue = defaultValueBackup;
    }

    try {
      const flagConfigurationString = getCachedFlagConfiguration(
        this.flagsValuesCache,
        flagName,
      );
      if (flagConfigurationString !== null) {
        const flagConfiguration = parseFlagConfiguration(
          flagConfigurationString,
        );
        const engine = javaToString(
          flagConfiguration === null || flagConfiguration === undefined
            ? null
            : flagConfiguration.engine,
        );
        const engineParameters =
          flagConfiguration.parameters === undefined
            ? null
            : flagConfiguration.parameters;
        if (engine === "string") {
          resultValue = EngineString.getValue(engineParameters);
        } else {
          this.logError(
            "getStringFlagValue() Flag (" + flagName + ") engine type MISMATCH",
          );
        }
      } else {
        this.logWarn(
          "getStringFlagValue() Flag (" +
            flagName +
            ") Remote Configuration NOT found ",
        );
      }
    } catch (error) {
      if (isParseException(error)) {
        this.logError(
          "getStringFlagValue() ParseException for Flag (" +
            flagName +
            "): " +
            error.message,
        );
      } else {
        this.logError(
          "getStringFlagValue() GeneralException for Flag (" +
            flagName +
            "): " +
            error.message,
        );
      }
      this.logStackTrace(error);
    }

    return resultValue;
  }

  getIntegerFlagValue(flagName, defaultValueBackup) {
    this.updateCache();

    let defaultValue = getDefaultFlagValue(this.defaultFlagsValues, flagName);
    if (defaultValue === null) {
      this.logWarn(
        "Default Value NOT set for Flag (" +
          flagName +
          "): Registering default value from dafaultValueBackup.",
      );
      setMapValue(
        this.defaultFlagsValues,
        flagName,
        String(defaultValueBackup),
      );
      defaultValue = String(defaultValueBackup);
    }

    let resultValue = null;
    try {
      resultValue = parseJavaInteger(defaultValue, false);
    } catch (error) {
      if (error.name !== "NumberFormatException") {
        throw error;
      }
      this.logError(
        "Using getIntegerFlagValue('" +
          flagName +
          "') to read a none Integer default flag value. Registering default value from dafaultValueBackup.",
      );
      setMapValue(
        this.defaultFlagsValues,
        flagName,
        String(defaultValueBackup),
      );
      resultValue = defaultValueBackup;
    }

    try {
      const flagConfigurationString = getCachedFlagConfiguration(
        this.flagsValuesCache,
        flagName,
      );
      if (flagConfigurationString !== null) {
        const flagConfiguration = parseFlagConfiguration(
          flagConfigurationString,
        );
        const engine = javaToString(
          flagConfiguration === null || flagConfiguration === undefined
            ? null
            : flagConfiguration.engine,
        );
        const engineParameters =
          flagConfiguration.parameters === undefined
            ? null
            : flagConfiguration.parameters;
        if (engine === "numeric") {
          resultValue = EngineNumeric.getValue(engineParameters);
        } else {
          this.logError(
            "getIntegerFlagValue() Flag (" + flagName + ") engine type MISMATCH",
          );
        }
      } else {
        this.logWarn(
          "getIntegerFlagValue() Flag (" +
            flagName +
            ") Remote Configuration NOT found ",
        );
      }
    } catch (error) {
      if (isParseException(error)) {
        this.logError(
          "getIntegerFlagValue() ParseException with Flag (" +
            flagName +
            "): " +
            error.message,
        );
      } else {
        this.logError(
          "getIntegerFlagValue() GeneralException with Flag (" +
            flagName +
            "): " +
            error.message,
        );
      }
      this.logStackTrace(error);
    }

    return resultValue;
  }

  booleanFlagIsTrue(flagName, defaultValueBackup, data) {
    const evaluationData = data === undefined ? {} : data;
    this.data = evaluationData;
    this.updateCache();

    let defaultValue = getDefaultFlagValue(this.defaultFlagsValues, flagName);
    if (defaultValue === null) {
      this.logWarn(
        "Default Value NOT set for Flag (" +
          flagName +
          "): Registering default value from dafaultValueBackup.",
      );
      setMapValue(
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
        "Using booleanFlagIsTrue('" +
          flagName +
          "') to read a none 1 or 0 default flag value. Registering default value from dafaultValueBackup.",
      );
      setMapValue(
        this.defaultFlagsValues,
        flagName,
        String(defaultValueBackup),
      );
      if (defaultValueBackup === 1) {
        resultValue = true;
      }
    }

    try {
      const flagConfigurationString = getCachedFlagConfiguration(
        this.flagsValuesCache,
        flagName,
      );
      if (flagConfigurationString !== null) {
        const flagConfiguration = parseFlagConfiguration(
          flagConfigurationString,
        );
        const engine = javaToString(
          flagConfiguration === null || flagConfiguration === undefined
            ? null
            : flagConfiguration.engine,
        );
        const engineParameters =
          flagConfiguration.parameters === undefined
            ? null
            : flagConfiguration.parameters;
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
            "booleanFlagIsTrue() Flag (" + flagName + ") engine type MISMATCH",
          );
        }
      } else {
        this.logWarn(
          "booleanFlagIsTrue() Flag (" +
            flagName +
            ") Remote Configuration NOT found ",
        );
      }
    } catch (error) {
      if (isParseException(error)) {
        this.logError(
          "booleanFlagIsTrue() ParseException with Flag (" +
            flagName +
            "): " +
            error.message,
        );
      } else {
        this.logError(
          "booleanFlagIsTrue() GeneralException with Flag (" +
            flagName +
            "): " +
            error.message,
        );
      }
      this.logStackTrace(error);
    }

    return resultValue;
  }

  updateCache() {
    const currentTimeStamp = Math.floor(Date.now() / 1000);

    if (currentTimeStamp - this.cacheTimeStamp > this.cacheSecondsTimeout) {
      this.cacheTimeStamp = currentTimeStamp;

      try {
        const jsonDataPulse = {
          client_id: this.clientId,
          data_map: {},
        };
        const keys = Object.keys(this.data);
        for (let index = 0; index < keys.length; index += 1) {
          setMapValue(
            jsonDataPulse.data_map,
            keys[index],
            this.data[keys[index]],
          );
        }
        this.data = {};

        const jsonBody = {};
        if (this.sendDataPulse) {
          jsonBody["data-pulse"] = jsonDataPulse;
        }

        const httpResult = this.executePost(
          this.endpointUrl + "/get-flags-config",
          JSON.stringify(jsonBody),
        );

        if (httpResult !== null) {
          const apiResponse = JSON.parse(httpResult);
          const flagsList = apiResponse.flags;

          for (let index = 0; index < flagsList.length; index += 1) {
            const flagValuePair = flagsList[index];
            const flagName = flagValuePair.name;
            const flagConfiguration = javaToString(
              flagValuePair.configuration,
            );
            if (hasOwn(this.defaultFlagsValues, flagName)) {
              setMapValue(
                this.flagsValuesCache,
                flagName,
                flagConfiguration,
              );
            }
          }
        }
      } catch (error) {
        if (isParseException(error)) {
          this.logError("updateCache() ParseException: " + error.message);
        } else {
          this.logWarn("updateCache(): GeneralException: " + error.message);
        }
        this.logStackTrace(error);
      }
    }
  }

  executePost(targetURL, body) {
    try {
      const response = http.post(targetURL, body, {
        headers: {
          "Content-Type": "application/json",
          "X-Access-Token": this.accessToken,
          "X-Context-Key": this.contextKey,
        },
        tags: { sdk_call: "get-flags-config" },
      });

      this.requestCount += 1;
      this.lastRequestUrl = targetURL;
      this.lastRequestBody = body;
      this.lastAccessToken = this.accessToken;
      this.lastContextKey = this.contextKey;
      this.lastResponse = response;

      // HttpURLConnection.getInputStream() throws for non-2xx responses, which
      // the real SDK catches and turns into a null response (defaults are used).
      if (response.status < 200 || response.status >= 300) {
        this.logError(
          "executePost() GeneralException to " +
            targetURL +
            "): HTTP status " +
            response.status,
        );
        return null;
      }

      return response.body;
    } catch (error) {
      this.logError(
        "executePost() GeneralException to " +
          targetURL +
          "): " +
          error.message,
      );
      return null;
    }
  }

  logStackTrace(error) {
    if (this.verboseErrorLog && error && error.stack) {
      console.error(error.stack);
    }
  }

  logWarn(message) {
    console.warn("[LibertyClient] " + message);
  }

  logError(message) {
    console.error("[LibertyClient] " + message);
  }
}
