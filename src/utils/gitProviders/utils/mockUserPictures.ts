/**
 * Used by the mock providers of the UI tests and of the documentation screenshots only: gives the
 * people of a fixture the picture its `userPictures` property holds (name to data URI), wherever
 * they are the author of something. The others keep their initials.
 */
export function addMockUserPictures(fixture: any): void {
  const pictures: Record<string, string> = fixture?.userPictures || {};
  const visit = (value: any): void => {
    if (!value || typeof value !== "object") {
      return;
    }
    if (pictures[value.authorLabel] && !value.authorPictureUrl) {
      value.authorPictureUrl = pictures[value.authorLabel];
    }
    Object.values(value).forEach(visit);
  };
  visit(fixture);
}
