/**
 * Reads an environment variable or throws if it's not set.
 * @param {string} envName - The name of the environment variable.
 * @returns {string} The value of the environment variable.
 * @throws {Error} If the environment variable is not set.
 */
const readEnvOrThrow = (envName) => {
  const value = process.env[envName];
  if (!value) throw new Error(`Missing env variable: ${envName}`);
  return value;
};

/**
 * Reads an environment variable that the process can run without.
 * @param {string} envName
 * @param {string} fallback value for a variable that is not set or is empty
 * @returns {string}
 */
export const readEnv = (envName, fallback) => process.env[envName] || fallback;

export default readEnvOrThrow;
