const defaultOpeningTime = "09:00";
const defaultClosingTime = "18:00";

export function getDefaultStudioHours() {
  return {
    openingTime: defaultOpeningTime,
    closingTime: defaultClosingTime,
  };
}

export function isValidStudioHours(openingTime: string, closingTime: string) {
  const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  return (
    timePattern.test(openingTime) &&
    timePattern.test(closingTime) &&
    openingTime < closingTime
  );
}

export function getHourlySlots(openingTime: string, closingTime: string) {
  const [openingHour, openingMinute] = openingTime.split(":").map(Number);
  const [closingHour, closingMinute] = closingTime.split(":").map(Number);
  const openingMinutes = openingHour * 60 + openingMinute;
  const closingMinutes = closingHour * 60 + closingMinute;
  const slots: string[] = [];

  for (let start = openingMinutes; start + 60 <= closingMinutes; start += 60) {
    slots.push(
      `${String(Math.floor(start / 60)).padStart(2, "0")}:${String(start % 60).padStart(2, "0")}`,
    );
  }

  return slots;
}
