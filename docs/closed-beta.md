# UNDA Social · დახურული ბეტა

2026 წლის 24 დეკემბერი · [აპი](https://app.unda.pro/) · [წევრის შესვლა](https://app.unda.pro/login) · [მიმომხილველის შესვლა](https://app.unda.pro/beta/login)

## ვის რა შეუძლია

- სტუმარი ხედავს 2027 წლის 15 იანვრის გვერდს. ანგარიშის შექმნა გამორთულია. დახურული სივრცის მოთხოვნა დაუშვებელი ანგარიშით არ შედის კაბინეტში. წევრებისთვის ხელმისაწვდომია არსებული ელფოსტა, პაროლი, Google და პაროლის აღდგენა.
- სერვერი ამოწმებს დადასტურებული ანგარიშის ID-ს შესვლისას, სესიის წაკითხვისას და დაცულ მისამართებზე. საწყისი სია მოიცავს პილოტის მფლობელსა და წინასწარ დადგენილ ადმინისტრატორს. არსებულ ანგარიშს სხვა დამატებითი უფლება არ ენიჭება. დაუშვებელი მომხმარებლის ძველი სესია ბეტის განმავლობაში ვერ გაივლის შემოწმებას.
- მოწვევისას ვამოწმებთ უკვე დადასტურებული ანგარიშის ვინაობას. უფლებამოსილი ოპერატორი განაახლებს სერვერის დახურულ სიას `UNDA_BETA_MEMBER_IDS` და გადატვირთავს აპს. მნიშვნელობები ერთმანეთისგან მძიმით გამოიყოფა. პირადი მონაცემები, სესიები და პაროლები რეპოზიტორიაში არ შეგვაქვს.
- მიმომხილველს აქვს დამოუკიდებელი სესია მაქსიმუმ ერთი საათით. ამ სესიით მიუწვდომელია კაბინეტი, ადმინისტრირება, გადახდები, გენერაცია, პილოტის ბრენდი და გვერდი. გამოიყენება იმავე აპის Facebook Login for Business და იგივე დაბრუნების მისამართი. არჩევანისა და ტოკენის ხანმოკლე მდგომარეობა მხოლოდ ერთ სერვერულ პროცესშია. აპის გადატვირთვის შემდეგ მიმომხილველი ხელახლა შედის. რამდენიმე პროცესზე გადასვლამდე გვჭირდება საერთო დაცული საცავი.
- პაროლი იქმნება სერვერზე. სამუშაო პროცესს გადაეცემა მხოლოდ მისი საკონტროლო მნიშვნელობა. განაცხადში წვდომის ცალკე გადაცემამდე შევამოწმოთ, რომ მოქმედების ვადა განაცხადის გაგზავნიდან ერთ წელს ფარავს. არც მომხმარებლის და არც Facebook-ის პაროლი არ გადაეცემა მიმომხილველს.

## შემოწმება და დაბრუნება

`bash b verify` ამოწმებს გაშვებულ ვერსიას, რეგისტრაციის შეზღუდვას, საჯარო სტატიკურ რესურსებს, მონაცემებისაგან იზოლირებულ შესვლას, რეალური Facebook-ავტორიზაციის ბმულის შექმნას, თანხმობის გაუქმებას, ხელახალი გამოყენების უარყოფასა და გამოსვლას. Facebook-ს მოთხოვნა ამ შემოწმებისას არ ეგზავნება. წარმატებული დამოუკიდებელი ავტორიზაცია მოსინჯეთ ცალკე ნებადართული სატესტო პორტფელითა და მის კუთვნილ გვერდზე უფლებამოსილი მომხმარებლით.

`bash b rollback` ჯერ აბრუნებს და ამოწმებს წინა IP-შეზღუდვას, შემდეგ გადადის წინა ვერსიაზე. სერვისების ავტომატური დავალებები გადართვისას ჩერდება და დასრულების შემდეგ განახლდება.

15 იანვარს გახსნა ცალკე კოორდინირებული განახლებაა. საჭიროა საჯარო რეგისტრაციისა და ყველა საჭირო მარშრუტის შემოწმება. ძველი IP-შეზღუდვის მოსახსნელი ბრძანება ამ ვერსიას არ ეხება. გადახდებისა და ავტომატური გამოქვეყნების ჩართვა ცალკე გადაწყვეტილებებია.

## რა შეიცვალა წინა გეგმასთან შედარებით

ამ ვერსიაში IP-ის მიხედვით დაშვება გაუქმებულია. ცალკე მისამართზე მოქმედებს მიმომხილველის იზოლირებული შესვლა. [წინა პილოტის](meta-review.md) IP-შეზღუდვის ინსტრუქციები და კერძო გაშვების სკრიპტები ამ ეტაპისთვის აღარ გამოიყენება. [საჯარო პოლიტიკის ცვლილება](https://github.com/theasylumagency/social-app/compare/849e9bf919db89e623eaf8fd79534a4f5c8372da...meta-review-draft) ცალკე მონახაზად რჩება.

სერვერზე გაშვებული აპის ვერსიაა [b4d914b74210](https://github.com/theasylumagency/social-app/commit/b4d914b74210ccc72bc53dd9a9b03f8fd67cfea3). [51301284ef51](https://github.com/theasylumagency/social-app/commit/51301284ef51c9709508fa1eb11f8ec499ebc54e) მოიცავს შესწორებულ გაშვების პროცედურასა და სერვერულ შემოწმებებს. შემოწმებისას მოწვეული და დაშვების გარეშე დარჩენილი ანგარიშები ცალკე დროებით მონაცემთა ბაზაში შეიქმნა. მოქმედ სერვერზე გამოყენებულია წინასწარ დადგენილი წევრები და ცალკე მიმომხილველი.

## Reviewer instructions · Saved draft

Sign in to the closed beta at https://app.unda.pro/beta/login using the dedicated UNDA review account. From the public homepage you can also choose შესვლა (Sign in), then Meta reviewer sign in. This dedicated English workspace is limited to the Facebook Page verification feature. No purchase, payment or access to a customer workspace is required.

UNDA uses Facebook Login for Business to check access to a Page. Have one test business portfolio and a Page owned by it available to your Facebook user. On Connections / Facebook, choose Check Facebook access, then Continue to Facebook. Sign in to Facebook with your own authorized test identity. Select just one current test business and one current Page owned by that business. Review the requested permissions. UNDA checks the granted permissions, your business list and owned Pages (business_management) and your Page list (pages_show_list). Multiple or mismatched assets stop verification.

On returning to UNDA check the selected business and Page. Click Verify this Page to recheck the lists and read the Page ID and name with the Page's token (pages_read_engagement). The expected result is Page access verified. To test cancellation choose Cancel on the confirmation screen. Sign out when finished. The app does not publish, modify assets, create ads or retain a permanent Facebook connection during this test.

### Access limitations

There is no geographic or IP restriction. Public registration is closed during the beta. The dedicated review sign-in is accessible at https://app.unda.pro/beta/login from any country. The review workspace is isolated from customer workspaces.
