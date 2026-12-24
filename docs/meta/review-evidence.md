# UNDA Social · Facebook Page review

2026 წლის 24 დეკემბერი · [App Review](https://developers.facebook.com/apps/1717116366864383/app-review/submissions/) · **მონახაზი, არ გაგზავნილა**

## რა დადასტურდა

[პილოტის ვერსიამ](https://github.com/theasylumagency/social-app/commit/849e9bf919db89e623eaf8fd79534a4f5c8372da) UNDA-ს გვერდი ორივეჯერ იპოვა მომხმარებლის სიაშიც და ნებადართული ბიზნესის კუთვნილ გვერდებშიც. დადასტურებისას უშუალოდ გვერდის დროებითი ტოკენით მიღებული სახელი და ID დაემთხვა. არჩეული იყო მხოლოდ ერთი მიმდინარე ბიზნესი და ერთი მიმდინარე გვერდი. დადასტურების შემდეგ აქტიური დროებითი არჩევანი აღარ დარჩა. Meta-ში მინიჭებული უფლება ძალაში რჩება. [შემოწმების პირობები](../meta-review.md).

Meta-ში გამოუქვეყნებელი აპის კატეგორიაა Business and pages. ხატულა და Website მითითებულია. სამი დასაბუთება და ვებსაიტის შემოწმების ინსტრუქცია შენახულია. რეალური პილოტის შეზღუდვა მონახაზში მითითებულია. განაცხადს აკლია მიმომხილველისთვის გამართული წვდომა, ჩანაწერები, მონაცემთა დამუშავების პასუხები და უფლებების გამოყენების დადასტურებები. ბიზნესის ვერიფიკაცია დასრულებულია. Advanced Access ჯერ არ მიგვიღია.

## რა უნდა დასრულდეს გაგზავნამდე

1. [Testing](https://developers.facebook.com/apps/1717116366864383/test/) პანელში ხელახლა შევამოწმოთ `business_management` და `pages_read_engagement`. ბოლო ნახვისას ორივე 0/1 იყო. პანელის მითითებით განახლებას შეიძლება 24 საათამდე დასჭირდეს. თუ სტატუსი არ შეიცვალა, შევადაროთ აპი, ტოკენის კონტექსტი და მოთხოვნები იმ ოპერაციებს, რომლებსაც Meta ითვლის. შევამოწმოთ საკმარისია თუ არა მხოლოდ გვერდის იდენტობის წაკითხვა მოთხოვნილი უფლების დასასაბუთებლად.
2. მოვამზადოთ და გარედან შევამოწმოთ იზოლირებული გარემო, სატესტო ანგარიში და ნებადართული სადემონსტრაციო გვერდი. არსებული პილოტი მოითხოვს კონკრეტულ მფლობელს, ბრენდსა და მოქმედ კავშირს. მიმომხილველს არ მივცეთ ბრენდის მფლობელის ანგარიში ან არსებული კლიენტების მონაცემები. მოქმედი აპის IP-შეზღუდვა შევინარჩუნოთ. მოვარგოთ მონახაზი რეალურ სატესტო მისამართს და ნაბიჯებს. წვდომის დეტალები შევიტანოთ მხოლოდ Meta-ს დახურულ ფორმაში.
3. გადავამოწმოთ [პოლიტიკის სამუშაო ცვლილება](../../scripts/public/policies.mjs), ვადაგასული არჩევანის გაწმენდა, მონაცემთა წაშლა და ნებართვის გაუქმება. შეთანხმების შემდეგ განვაახლოთ საჯარო ტექსტი, გადავამოწმოთ გამოქვეყნებული ვერსია და ფაქტების მიხედვით შევავსოთ Data handling. დავაზუსტოთ კომპანიის მიერ რეალურად გამოყენებული სერვისები და პასუხისმგებელი პირი.
4. ჩავწეროთ რეალური ავტორიზაცია სატესტო გარემოში. თითოეული უფლების ვიდეოში ჩანდეს მისი დანიშნულება და ხილული შედეგი. შესვლა, კავშირები, Facebook-ის თანხმობა, ერთი მიმდინარე გვერდისა და ბიზნესის არჩევა, სახელის ნახვა, დადასტურება და წარმატების ეკრანი. ცალკე ვამოწმებთ გაუქმებას. არ გამოვაჩინოთ საიდუმლოები, დაბრუნების მისამართის პარამეტრები ან სხვა ბიზნესების ინფორმაცია.
5. გადავამოწმოთ ნებართვების შესაბამისობა, მათ შორის `public_profile`. თუ რომელიმე უფლების საჭიროება რეალურად არ დასტურდება, შევამციროთ მოთხოვნა და გავიმეოროთ ტესტი. უფლებების გამოყენებისა და მონაცემთა დამუშავების დადასტურებები ეკუთვნის უფლებამოსილ პირს. განაცხადის გაგზავნა ცალკე გადაწყვეტილებაა.

## Website · Reviewer instructions

UNDA integrates Facebook Login for Business for Page access verification. Sign in to UNDA separately. In the brand workspace open კავშირები (Connections) and select Facebook-თან პირდაპირი კავშირის შემოწმება (Check direct Facebook access). Click შემოწმების დაწყება (Start verification), then Facebook-ზე გადასვლა (Continue to Facebook). Select only the designated current Page and its current business portfolio. Review the requested access in Facebook and return to UNDA.

UNDA checks /me/permissions, /me/accounts (pages_show_list) and the selected business's owned_pages (business_management). On “ეს შენი ბრენდის გვერდია?” (Is this your brand’s Page?), check the Page name and click დიახ, შეამოწმე (Yes, verify). UNDA checks the lists again and reads the Page ID and name using the Page token (pages_read_engagement). A match shows “პირდაპირი წვდომა დადასტურდა” (Direct access verified). გაუქმება (Cancel) discards the temporary selection. This verification does not publish, launch ads, or replace the existing connection.

**Current access limitation recorded in the draft**

During the private pilot the production website is restricted by an IP allowlist, independent of country. External reviewer access has not yet been enabled. The pilot is restricted to an authorized workspace, portfolio and Page.

## Allowed usage · Saved descriptions

### pages_read_engagement

UNDA helps the administrator of a Facebook Page verify the Page linked to a brand workspace. After the administrator selects a Page in Facebook Login for Business, UNDA displays its name and asks for confirmation. On confirmation we request a Page access token for that Page and read its ID and name again using the Page token. We check these against the Page selected from the authorized lists and the workspace’s expected Page. This verifies access in the context of the Page itself and helps prevent a brand administrator from working with the wrong Page. A missing grant or identity mismatch stops verification. This read-only flow does not retrieve posts, follower profiles or messages, publish content, or create ads. We discard the temporary access credentials after confirmation.

### pages_show_list

A brand administrator opens Connections in UNDA and chooses to check direct Facebook Page access. The administrator selects the current Page in Facebook Login for Business. With pages_show_list, UNDA reads the Pages available to that person through /me/accounts. For a business-owned Page we compare that list with the authorized portfolio’s owned Pages. The pilot shows the name of the matching Page for confirmation. An unrelated Page cannot be selected by entering an ID. A public Page name alone is insufficient to establish access. This step helps an administrator who manages several Pages verify the right Page for the brand. UNDA does not retain the full list or change the existing connection.

### business_management

UNDA uses business_management to identify a Facebook Page that belongs to the business portfolio authorized by its administrator. In the business Page verification flow, the administrator selects a current Page and a current business in Facebook Login for Business. We read the selected portfolio’s owned_pages edge and check the Page IDs and names against the administrator’s Page list when that list is available. A person’s Page list alone can omit business-linked Pages and does not establish portfolio ownership. We show the matching Page for confirmation and independently verify access with that Page’s own token. The pilot is restricted to one business and its designated Page. The permission is used for reads only. UNDA does not assign roles, change business assets, grant third-party access, create ad accounts, or run campaigns in this flow.

[სარეკლამო გეგმა](../meta-ads.md) ცალკეა. ამ ტესტით არც პოსტის გამოქვეყნება და არც რეკლამის მართვა არ მოგვითხოვია.
