// Only these public outcomes may cross the callback redirect. Never forward provider text.
export function connectionNotice(code: unknown): string | null {
  if (code === "facebookPages") return "Facebook-მა არცერთ გვერდზე არ მოგვცა წვდომა. შედი იმ პროფილით, რომლითაც გვერდს მართავ. Facebook-ში გადაამოწმე წვდომის პარამეტრები და მონიშნე ბრენდის გვერდი. თუ ის ბიზნესპორტფელშია, შესაბამისი ბიზნესიც აირჩიე."
  if (code === "providerLimit") return "UNDA-ს მხარეს ახალი ანგარიშის დამატების ლიმიტი ამოიწურა. შენგან დამატებითი გადახდა საჭირო არ არის. დახმარებისთვის მოგვწერე support@unda.pro-ზე."
  if (code === "expired") return "ავტორიზაციის დრო ამოიწურა. თავიდან დაიწყე დაკავშირება."
  if (code === "rateLimited") return "ბევრი მცდელობა იყო. სცადე ცოტა მოგვიანებით."
  return null
}
