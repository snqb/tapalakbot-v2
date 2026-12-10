(ns tapalakbot.listing-facts-test
  (:require [clojure.test :refer [deftest is]]
            [tapalakbot.listing-facts :as facts]))

(deftest real-description-lines-and-source-preservation
  (let [desc (str "Продаю iPad Air 4 (2020) на 64 ГБ Wi-Fi.\n"
                  "Основные характеристики:\n"
                  "* Экран: 10.9 дюймов Liquid Retina\n"
                  "* Память: 64 ГБ\n"
                  "* Процессор: Apple A14 Bionic\n"
                  "* Поддержка Apple Pencil 2 и клавиатур Magic Keyboard")
        card {:desc desc :params [] :price 28000 :currency "KGS"
              :url "https://lalafo.kg/item/1"}]
    (is (= [["Экран" "10.9 дюймов Liquid Retina"]
            ["Память" "64 ГБ"] ["Процессор" "Apple A14 Bionic"]]
           (facts/characteristics card)))
    (is (= ["Продаю iPad Air 4 (2020) на 64 ГБ Wi-Fi."
            "Основные характеристики:"
            "Поддержка Apple Pencil 2 и клавиатур Magic Keyboard"]
           (facts/description-points card)))
    (is (= desc (:desc card)))
    (is (= [28000 "KGS" "https://lalafo.kg/item/1"]
           ((juxt :price :currency :url) card)))))

(deftest parameter-shapes-priority-conflicts-and-junk
  (let [card {"params" [{"name" "Память" "value" {"value" "64" "unit" "ГБ"}}
                         {"label" "Цвет" "values" [{"name" "Синий"} {"name" "Серый"}]}
                         ["Экран" "10.9 дюймов"]
                         {"name" "Цена" "value" "5000 KGS"}
                         {"name" "Пусто" "value" " "}
                         {"name" "Ссылка" "value" "https://example.com"}
                         {"name" "Мусор" "value" "<script>bad</script>"}
                         {"name" "Служебное" "value" {"id" 42}}]
              "year" 2020 "mileage" "100 км"
              "desc" "Память: 64 ГБ\nПамять: 128 ГБ\nГод: 2020\nТелефон: +996555123456"}]
    (is (= [["Память" "64 ГБ"] ["Цвет" "Синий"] ["Цвет" "Серый"]
            ["Экран" "10.9 дюймов"] ["Год" "2020"] ["Пробег" "100 км"]
            ["Память" "128 ГБ"]]
           (facts/characteristics card)))))

(deftest maps-and-description-points
  (is (= [["memory" "128 GB"] ["Экран" "Retina"]]
         (facts/characteristics {:params {"memory" "128 GB"}
                                 :desc "Экран: Retina"})))
  (is (= ["Машину покупала для учёбы." "Работает без проблем."
          "Есть педаль"]
         (facts/description-points
          {:desc "Машину покупала для учёбы. Работает без проблем.\n- Есть педаль\n+996 555 123 456\nhttps://example.com\n<b>тег</b>"}))))

(deftest comparison-slots-preserve-order-and-provenance
  (let [fields (facts/comparison-fields ["Год" "Цвет салона" "Пробег" "Выдумка"])
        card {:comparison-params [{"name" "Год выпуска" "value" "2021"}
                                  {"name" "Цвет салона" "value" "чёрный: кожа & ткань"}]
              :params [{"name" "Год" "value" "2018"}
                       {"name" "Цвет салона" "value" "белый"}
                       {"name" "Пробег (км.)" "value" "123000"}]}]
    (is (= [{:label "Год" :value "2021"}
            {:label "Цвет салона" :value "чёрный: кожа & ткань"}
            {:label "Пробег" :value "123000 км"}
            {:label nil :value nil}]
           (facts/comparison-slots card fields)))
    (is (= "Год: 2021 · Цвет салона: чёрный: кожа & ткань · Пробег: 123000 км"
           (facts/comparison-brief card fields)))
    (is (facts/missing-comparison-fields? card fields))))

(deftest comparison-slots-keep-missing-middle-and-trailing-fields
  (let [fields (facts/comparison-fields ["Год" "Пробег" "Топливо" "Цвет"])
        card {:params [{"name" "Год" "value" "2020"}
                       {"name" "Топливо" "value" "Бензин"}]}]
    (is (= [{:label "Год" :value "2020"}
            {:label "Пробег" :value nil}
            {:label "Топливо" :value "Бензин"}
            {:label nil :value nil}]
           (facts/comparison-slots card fields)))
    (is (= "Год: 2020 · Топливо: Бензин" (facts/comparison-brief card fields)))
    (is (facts/missing-comparison-fields? card fields))))

(deftest comparison-slots-reject-incomplete-values
  (let [fields (facts/comparison-fields ["Пробег" "Материал" "Цвет"])
        card {:comparison-params [{"name" "Пробег" "value" ["120" "https://example.com"]}
                                  {"name" "Материал" "value" ["Кожа" "https://example.com"]}
                                  {"name" "Цвет" "value" (apply str (repeat 73 "а"))}]
              :params [{"name" "Пробег" "value" "130 км"}]}]
    (is (= [{:label "Пробег" :value "130 км"}
            {:label nil :value nil}
            {:label nil :value nil}]
           (facts/comparison-slots card fields)))
    (is (= "Пробег: 130 км" (facts/comparison-brief card fields)))))
