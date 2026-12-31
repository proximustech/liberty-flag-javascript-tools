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
// Keep the behaviour in this file aligned with LibertyClient.java. It is not a
// production SDK; it is a test double that fails loudly when the API contract
// consumed by the real SDK changes.

import http from "k6/http";
import { API_URL, CLIENT_ID, CONTEXT_KEY, READ_ACCESS_TOKEN } from "./config.js";

function strip(value) {
  return String(value).trim();
}

function getParameters(configuration) {
  if (!configuration || !configuration.parameters) {
    throw new Error("Flag configuration has no parameters");
  }
  return configuration.parameters;
}

function conditionMatches(condition, data) {
  const firstParameter = condition.first_parameter;
  const secondParameter = condition.second_parameter;
  const operator = condition.operator_parameter;

  if (!Object.prototype.hasOwnProperty.call(data, firstParameter)) {
    throw new Error("Missing data map key: " + firstParameter);
  }

  const firstValue = String(data[firstParameter]);

  if (operator === "equal") {
    return firstValue === secondParameter;
  }
  if (operator === "different") {
    return firstValue !== secondParameter;
  }
  if (operator === "greater_than") {
    return parseInt(firstValue, 10) > parseInt(secondParameter, 10);
  }
  if (operator === "less_than") {
    return parseInt(firstValue, 10) < parseInt(secondParameter, 10);
  }
  if (operator === "is_in") {
    return secondParameter.split("|").indexOf(firstValue) !== -1;
  }

  return false;
}

function allConditionsMatch(conditions, data) {
  let fulfilled = false;

  for (let index = 0; index < conditions.length; index += 1) {
    fulfilled = conditionMatches(conditions[index], data);
    if (!fulfilled) {
      break;
    }
  }

  return fulfilled;
}

function anyConditionMatches(conditions, data) {
  let fulfilled = false;

  for (let index = 0; index < conditions.length; index += 1) {
    fulfilled = conditionMatches(conditions[index], data);
    if (fulfilled) {
      break;
    }
  }

  return fulfilled;
}

export const EngineString = {
  getValue(parameters) {
    return strip(parameters.value);
  },
};

export const EngineNumeric = {
  getValue(parameters) {
    return parseInt(strip(parameters.value), 10);
  },
};

export const EngineBoolean = {
  getValue(parameters) {
    return strip(parameters.status) === "true";
  },
};

export const EngineBooleanConditionedTrue = {
  getValue(parameters, data) {
    return allConditionsMatch(parameters.conditions, data);
  },
};

export const EngineBooleanConditionedFalse = {
  getValue(parameters, data) {
    return !allConditionsMatch(parameters.conditions, data);
  },
};

export const EngineBooleanConditionedOrTrue = {
  getValue(parameters, data) {
    return anyConditionMatches(parameters.conditions, data);
  },
};

export const EngineBooleanConditionedOrFalse = {
  getValue(parameters, data) {
    return !anyConditionMatches(parameters.conditions, data);
  },
};

export class LibertyClient {
  constructor(options) {
    const settings = options || {};

    this.clientId = settings.clientId || CLIENT_ID;
    this.endpointUrl = String(settings.endpointUrl || API_URL).replace(
      /\/+$/,
      "",
    );
    this.accessToken = settings.accessToken || READ_ACCESS_TOKEN;
    this.contextKey =
      settings.contextKey === undefined ? CONTEXT_KEY : settings.contextKey;
    this.cacheSecondsTimeout =
      settings.cacheSecondsTimeout === undefined
        ? 60
        : settings.cacheSecondsTimeout;
    this.verboseErrorLog = Boolean(settings.verboseErrorLog);
    this.sendDataPulse = Boolean(settings.sendDataPulse);
    this.defaultFlagsValues = settings.defaultFlagsValues || {};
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

    let resultValue = this.defaultFlagsValues[flagName];
    if (resultValue === undefined || resultValue === null) {
      this.logWarn(
        "Default Value NOT set for Flag (" +
          flagName +
          "): Registering default value from defaultValueBackup.",
      );
      this.defaultFlagsValues[flagName] = defaultValueBackup;
      resultValue = defaultValueBackup;
    }

    try {
      const configuration = this.flagsValuesCache[flagName];
      if (configuration !== undefined && configuration !== null) {
        const parameters = getParameters(configuration);
        if (configuration.engine === "string") {
          resultValue = EngineString.getValue(parameters);
        } else {
          this.logError("getStringFlagValue() Flag (" + flagName + ") engine type MISMATCH");
        }
      } else {
        this.logWarn(
          "getStringFlagValue() Flag (" + flagName + ") Remote Configuration NOT found",
        );
      }
    } catch (error) {
      this.logError(
        "getStringFlagValue() exception for Flag (" +
          flagName +
          "): " +
          error.message,
      );
    }

    return resultValue;
  }

  getIntegerFlagValue(flagName, defaultValueBackup) {
    this.updateCache();

    let defaultValue = this.defaultFlagsValues[flagName];
    if (defaultValue === undefined || defaultValue === null) {
      this.logWarn(
        "Default Value NOT set for Flag (" +
          flagName +
          "): Registering default value from defaultValueBackup.",
      );
      this.defaultFlagsValues[flagName] = String(defaultValueBackup);
      defaultValue = String(defaultValueBackup);
    }

    let resultValue = parseInt(defaultValue, 10);
    if (isNaN(resultValue)) {
      this.logError(
        "Using getIntegerFlagValue('" +
          flagName +
          "') to read a non Integer default flag value. Registering default value from defaultValueBackup.",
      );
      this.defaultFlagsValues[flagName] = String(defaultValueBackup);
      resultValue = defaultValueBackup;
    }

    try {
      const configuration = this.flagsValuesCache[flagName];
      if (configuration !== undefined && configuration !== null) {
        const parameters = getParameters(configuration);
        if (configuration.engine === "numeric") {
          resultValue = EngineNumeric.getValue(parameters);
        } else {
          this.logError("getIntegerFlagValue() Flag (" + flagName + ") engine type MISMATCH");
        }
      } else {
        this.logWarn(
          "getIntegerFlagValue() Flag (" + flagName + ") Remote Configuration NOT found",
        );
      }
    } catch (error) {
      this.logError(
        "getIntegerFlagValue() exception for Flag (" +
          flagName +
          "): " +
          error.message,
      );
    }

    return resultValue;
  }

  booleanFlagIsTrue(flagName, defaultValueBackup, data) {
    const evaluationData = data || {};
    this.data = evaluationData;
    this.updateCache();

    let defaultValue = this.defaultFlagsValues[flagName];
    if (defaultValue === undefined || defaultValue === null) {
      this.logWarn(
        "Default Value NOT set for Flag (" +
          flagName +
          "): Registering default value from defaultValueBackup.",
      );
      this.defaultFlagsValues[flagName] = String(defaultValueBackup);
      defaultValue = String(defaultValueBackup);
    }

    let resultValue = false;
    if (defaultValue === "1") {
      resultValue = true;
    } else if (defaultValue !== "0") {
      this.logError(
        "Using booleanFlagIsTrue('" +
          flagName +
          "') to read a non 1 or 0 default flag value. Registering default value from defaultValueBackup.",
      );
      this.defaultFlagsValues[flagName] = String(defaultValueBackup);
      if (defaultValueBackup === 1) {
        resultValue = true;
      }
    }

    try {
      const configuration = this.flagsValuesCache[flagName];
      if (configuration !== undefined && configuration !== null) {
        const parameters = getParameters(configuration);
        if (configuration.engine === "boolean") {
          resultValue = EngineBoolean.getValue(parameters);
        } else if (configuration.engine === "boolean_conditioned_true") {
          resultValue = EngineBooleanConditionedTrue.getValue(parameters, evaluationData);
        } else if (configuration.engine === "boolean_conditioned_false") {
          resultValue = EngineBooleanConditionedFalse.getValue(parameters, evaluationData);
        } else if (configuration.engine === "boolean_conditionedor_true") {
          resultValue = EngineBooleanConditionedOrTrue.getValue(parameters, evaluationData);
        } else if (configuration.engine === "boolean_conditionedor_false") {
          resultValue = EngineBooleanConditionedOrFalse.getValue(parameters, evaluationData);
        } else {
          this.logError("booleanFlagIsTrue() Flag (" + flagName + ") engine type MISMATCH");
        }
      } else {
        this.logWarn(
          "booleanFlagIsTrue() Flag (" + flagName + ") Remote Configuration NOT found",
        );
      }
    } catch (error) {
      this.logError(
        "booleanFlagIsTrue() exception for Flag (" +
          flagName +
          "): " +
          error.message,
      );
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
          jsonDataPulse.data_map[keys[index]] = this.data[keys[index]];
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
          const flagsList = apiResponse.flags || [];

          for (let index = 0; index < flagsList.length; index += 1) {
            const flagValuePair = flagsList[index];
            const flagName = flagValuePair.name;
            if (
              Object.prototype.hasOwnProperty.call(
                this.defaultFlagsValues,
                flagName,
              )
            ) {
              this.flagsValuesCache[flagName] = flagValuePair.configuration;
            }
          }
        }
      } catch (error) {
        this.logWarn("updateCache() exception: " + error.message);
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
        return null;
      }

      return response.body;
    } catch (error) {
      this.logError(
        "executePost() exception to " + targetURL + ": " + error.message,
      );
      return null;
    }
  }

  logWarn(message) {
    if (this.verboseErrorLog) {
      console.warn("[LibertyClient] " + message);
    }
  }

  logError(message) {
    if (this.verboseErrorLog) {
      console.error("[LibertyClient] " + message);
    }
  }
}
