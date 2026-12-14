export function isStagingEnvironment(): boolean {
  return process.env.EXPO_PUBLIC_APP_ENV === 'staging'
    || (process.env.EXPO_PUBLIC_API_URL ?? '').includes('foodie-api-staging');
}
