module.exports = ({ config }) => {
  const apiUrl = process.env.EXPO_PUBLIC_API_URL ?? '';
  const universalLinkHost = apiUrl.includes('foodie-api-staging')
    ? 'foodie-staging.pages.dev'
    : 'foodie.tjm.sk';

  return {
    ...config,
    ios: {
      ...config.ios,
      associatedDomains: [`applinks:${universalLinkHost}`],
    },
  };
};
